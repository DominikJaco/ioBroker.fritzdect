'use strict';

const { pbkdf2 } = require('node:crypto');
const { promisify } = require('node:util');
const derive = promisify(pbkdf2);
const loginPath = '/login_sid.lua?version=2';

/** Only these errors may be forwarded to logs and admin callbacks. */
class RestError extends Error {}

/** HTTP failure with an optional numeric FRITZ!OS error code, never the response text. */
class RestHttpError extends RestError {
    /**
     * @param {number} status HTTP status
     * @param {number} [code] FRITZ!OS error code
     */
    constructor(status, code) {
        super(code === 3001 ? `REST: permission denied (3001, HTTP ${status})` : `REST: HTTP ${status}`);
        this.status = status;
        this.code = Number.isSafeInteger(code) && Math.abs(Number(code)) <= 2147483647 ? code : undefined;
    }
}

// A response can contain several errors. Permission denial rules out UID retries.
const errorCode = errors => {
    if (!Array.isArray(errors)) {
        return undefined;
    }
    return errors.some(entry => entry?.code === 3001 || entry?.code === '3001') ? 3001 : errors[0]?.code;
};
const permissionDenied = error => error instanceof RestHttpError && error.code === 3001;

const safeMessage = error => (error instanceof RestError ? error.message : 'REST request failed');

/**
 * Compute a FRITZ!OS v2 login response without blocking the adapter.
 *
 * @param {string} challenge PBKDF2 challenge
 * @param {string} password Configured password
 * @returns {Promise<string>} Salt and derived key
 */
async function challengeResponse(challenge, password) {
    const parts = /^2\$(\d{1,7})\$((?:[\da-f]{2}){1,64})\$(\d{1,7})\$((?:[\da-f]{2}){1,64})$/i.exec(challenge);
    if (!parts || [Number(parts[1]), Number(parts[3])].some(n => n < 1 || n > 1000000)) {
        throw new RestError('REST: unsupported login challenge');
    }
    const first = await derive(password, Buffer.from(parts[2], 'hex'), Number(parts[1]), 32, 'sha256');
    const second = await derive(first, Buffer.from(parts[4], 'hex'), Number(parts[3]), 32, 'sha256');
    return `${parts[4]}$${second.toString('hex')}`;
}

/** One session per adapter instance, shared by polling, commands and diagnostics. */
class RestClient {
    /**
     * @param {{Url: string, Username?: string, Password: string}} settings Instance settings
     * @param {typeof fetch} request HTTP transport
     */
    constructor(settings, request = fetch) {
        const address = String(settings.Url || '').trim();
        if (!address || !settings.Password) {
            throw new RestError('REST: address and password required');
        }
        const target = address.includes('://') ? address : `http://${address}`;
        if (!URL.canParse(target)) {
            throw new RestError('REST: invalid address');
        }
        const url = new URL(target);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
            throw new RestError('REST: invalid address');
        }
        this.origin = url.origin;
        this.username = settings.Username || '';
        this.password = settings.Password;
        this.request = request;
        this.controller = new AbortController();
        this.sid = '';
        this.rights = {};
        this.blockedUntil = 0;
        this.loginFailures = 0;
    }

    /** Release the FRITZ!OS session after a standalone diagnostic. */
    async logout() {
        if (this.sid) {
            const sid = this.sid;
            this.sid = '';
            const xml = await this.send(loginPath, { method: 'POST', body: new URLSearchParams({ sid, logout: '1' }) });
            if (!xml.includes('<SID>0000000000000000</SID>')) {
                throw new RestError('REST: logout not confirmed');
            }
        }
    }

    /** Cancel pending requests and prevent subsequent writes. */
    stop() {
        this.controller.abort();
        this.sid = '';
    }

    /**
     * @param {string} path Absolute path on this instance's host
     * @param {RequestInit} options Request parameters
     * @returns {Promise<string>} Response text
     */
    async send(path, options) {
        this.controller.signal.throwIfAborted();
        const response = await this.request(new URL(path, this.origin), {
            ...options,
            redirect: 'error',
            signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(10000)]),
        });
        if (!response.ok) {
            if (response.status === 400 && path.startsWith('/api/v0/smarthome/')) {
                // Error messages may echo identifiers and private settings.
                const body = await response.json().catch(() => undefined);
                const errors = body && typeof body === 'object' && 'errors' in body ? body.errors : null;
                throw new RestHttpError(response.status, errorCode(errors));
            }
            await response.body?.cancel();
            throw new RestHttpError(response.status);
        }
        return response.text();
    }

    /** Authenticate with or without a username. */
    async login() {
        if (Date.now() < this.blockedUntil) {
            throw new RestError('REST: login temporarily blocked');
        }
        try {
            await this.authenticate();
            this.loginFailures = 0;
        } catch (error) {
            // Keep a failed login from repeating for each unit in a poll.
            this.loginFailures = Math.min(7, this.loginFailures + 1);
            this.blockedUntil = Math.max(
                this.blockedUntil,
                Date.now() + Math.min(60000, 1000 * 2 ** (this.loginFailures - 1)),
            );
            throw error;
        }
    }

    /** Request a new session, respecting the block time in both login responses. */
    async authenticate() {
        const challengeXml = await this.send(loginPath, { method: 'GET' });
        const block = Number(/<BlockTime>(\d+)<\/BlockTime>/.exec(challengeXml)?.[1] || 0);
        if (block) {
            this.blockedUntil = Date.now() + block * 1000;
            throw new RestError('REST: login temporarily blocked');
        }
        const challenge = /<Challenge>([^<]+)<\/Challenge>/.exec(challengeXml)?.[1];
        const response = await challengeResponse(challenge || '', this.password);
        const xml = await this.send(loginPath, {
            method: 'POST',
            body: new URLSearchParams({ username: this.username, response }),
        });
        const sid = /<SID>([a-f0-9]{16})<\/SID>/i.exec(xml)?.[1];
        if (!sid || sid === '0000000000000000') {
            const delay = Number(/<BlockTime>(\d+)<\/BlockTime>/.exec(xml)?.[1] || 0);
            this.blockedUntil = Date.now() + delay * 1000;
            throw new RestError('REST: login rejected');
        }
        this.sid = sid;
        this.rights = Object.fromEntries(
            [...xml.matchAll(/<Name>([\w-]+)<\/Name>\s*<Access>(\d+)<\/Access>/g)].map(m => [m[1], Number(m[2])]),
        );
    }

    /**
     * @param {string} path Smart Home resource
     * @param {string} method HTTP verb
     * @param {object | null} payload Partial update
     * @param {boolean} retry Allow one session renewal on reads
     */
    async api(path, method = 'GET', payload = null, retry = true) {
        if (!this.sid) {
            await this.login();
        }
        const headers = { Accept: 'application/json', Authorization: `AVM-SID ${this.sid}` };
        let raw;
        try {
            raw = await this.send(`/api/v0/smarthome/${path}`, {
                method,
                headers: payload === null ? headers : { ...headers, 'Content-Type': 'application/json' },
                body: payload === null ? undefined : JSON.stringify(payload),
            });
        } catch (error) {
            // A 403 on a configuration resource can mean insufficient rights.
            // Retain the session for the other units in that poll.
            if (
                error instanceof RestHttpError &&
                (error.status === 401 || (error.status === 403 && (path === 'overview' || method !== 'GET')))
            ) {
                this.sid = '';
                this.rights = {};
                // A failed write must never be replayed automatically.
                if (retry && method === 'GET') {
                    return this.api(path, method, payload, false);
                }
            }
            throw error;
        }
        if (!raw.trim() && method !== 'GET') {
            return;
        }
        const data = JSON.parse(raw);
        if (errorCode(data?.errors) === 3001) {
            throw new RestHttpError(200, 3001);
        }
        if (!data || typeof data !== 'object' || (data.errors && data.errors.length !== 0)) {
            throw new RestError('REST: request rejected');
        }
        return data;
    }
}

module.exports = { RestClient, RestError, RestHttpError, permissionDenied, safeMessage };
