'use strict';
const assert = require('node:assert/strict');
const { pbkdf2Sync } = require('node:crypto');
const { describe, it } = require('mocha');
const { RestClient, safeMessage } = require('../lib/rest-client');

const challenge = '<Challenge>2$10$0102$20$0304</Challenge>';
const session = '<SID>ABCDEF0123456789</SID><Rights><Name>Smarthome</Name><Access>2</Access></Rights>';
function setup(...results) {
    const calls = [];
    const request = async (url, options) => {
        calls.push({ url, options });
        const result = results.shift();
        assert.ok(result !== undefined, 'unexpected request');
        return result instanceof Response ? result : new Response(result);
    };
    return { client: new RestClient({ Url: 'https://gateway.invalid:8443', Password: 'testä' }, request), calls };
}
describe('REST session', () => {
    it('authenticates with a blank username and renews once on read', async () => {
        const { client, calls } = setup(
            challenge,
            session,
            new Response(null, { status: 401 }),
            challenge,
            session,
            '{"units":[]}',
        );
        assert.deepEqual(await client.api('overview'), { units: [] });
        const hash = pbkdf2Sync('testä', Buffer.from([1, 2]), 10, 32, 'sha256');
        const expected = pbkdf2Sync(hash, Buffer.from([3, 4]), 20, 32, 'sha256').toString('hex');
        assert.equal(calls[1].options.body.get('response'), '0304$' + expected);
        assert.equal(calls[1].options.body.get('username'), '');
        assert.equal(calls[2].options.headers.Authorization, 'AVM-SID ABCDEF0123456789');
        assert.equal(calls[2].url.pathname, '/api/v0/smarthome/overview');
        assert.deepEqual(client.rights, { Smarthome: 2 });
        assert.ok(
            calls.every(
                ({ url, options }) => url.origin === 'https://gateway.invalid:8443' && options.redirect === 'error',
            ),
        );
        client.stop();
        assert.ok(calls[5].options.signal.aborted);
        await assert.rejects(client.api('overview'));
        assert.equal(calls.length, 6);
    });
    it('does not retry a write, expose error bodies or accept error lists', async () => {
        const { client, calls } = setup(
            challenge,
            session,
            new Response('secret', { status: 403 }),
            challenge,
            session,
            '{"errors":[{"message":"secret"}]}',
            '',
        );
        await assert.rejects(client.api('overview/units/x', 'PUT', {}), /403/);
        assert.equal(calls.length, 3);
        await assert.rejects(client.api('overview/units/x', 'PUT', {}), /request rejected/);
        assert.equal(safeMessage(new Error('secret')), 'REST request failed');
        await client.api('overview/units/x', 'PUT', {});
    });
    it('keeps the session on optional configuration denial and logs out without a SID in the URL', async () => {
        const { client, calls } = setup(
            challenge,
            session,
            new Response(null, { status: 403 }),
            '{}',
            '<SID>0000000000000000</SID>',
        );
        await assert.rejects(client.api('configuration/units/unit'), /403/);
        await client.api('overview');
        await client.logout();
        assert.equal(calls.length, 5);
        assert.equal(calls[4].url.search, '?version=2');
        assert.equal(calls[4].options.body.get('logout'), '1');
        assert.equal(client.sid, '');
    });
    it('recognizes permission errors on writes and in error lists without leaking response data', async () => {
        const errors = [{ code: 123 }, { code: '3001', message: 'private' }];
        const { client, calls } = setup(
            challenge,
            session,
            Response.json({ errors }, { status: 400 }),
            Response.json({ errors }),
        );
        for (const method of ['PUT', 'GET']) {
            await assert.rejects(client.api('configuration/units/unit', method), error => {
                assert.match(safeMessage(error), /permission denied.*3001/);
                assert.doesNotMatch(safeMessage(error), /private/);
                return true;
            });
        }
        assert.equal(calls.length, 4);
    });
    it('honors block time and refuses an invalid SID', async () => {
        const { client, calls } = setup('<BlockTime>120</BlockTime>');
        await assert.rejects(client.api('overview'), /blocked/);
        await assert.rejects(client.api('overview'), /blocked/);
        assert.equal(calls.length, 1);
        await assert.rejects(setup(challenge, '<SID>0000000000000000</SID>').client.api('overview'), /rejected/);
    });
    it('respects BlockTime in rejected login replies and recovers after the deadline', async () => {
        const { client, calls } = setup(
            challenge,
            '<BlockTime>120</BlockTime><SID>0000000000000000</SID>',
            challenge,
            session,
            '{}',
        );
        const before = Date.now();
        await assert.rejects(client.api('overview'), /rejected/);
        assert.ok(client.blockedUntil >= before + 120000);
        await assert.rejects(client.api('overview'), /blocked/);
        assert.equal(calls.length, 2);
        client.blockedUntil = 0;
        await client.api('overview');
        assert.equal(client.loginFailures, 0);
    });
    it('backs off after challenge failures without replaying a write', async () => {
        const { client, calls } = setup(new Response(null, { status: 503 }), new Response(null, { status: 503 }));
        for (const delay of [1000, 2000]) {
            client.blockedUntil = 0;
            const before = Date.now();
            await assert.rejects(client.api('overview/units/1', 'PUT', {}), /503/);
            assert.ok(client.blockedUntil >= before + delay);
            await assert.rejects(client.api('overview'), /blocked/);
        }
        assert.equal(calls.length, 2);
    });
    it('distinguishes a local pause after TLS failure from a box BlockTime and HTTP 429', async () => {
        const { client, calls } = setup();
        client.request = async () => {
            throw new TypeError('secret URL', {
                cause: Object.assign(new Error('private'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }),
            });
        };
        await assert.rejects(client.api('overview'), /login challenge.*DEPTH_ZERO_SELF_SIGNED_CERT/);
        client.request = async () => {
            calls.push(true);
            return new Response('private');
        };
        await assert.rejects(client.api('overview'), error => {
            assert.match(safeMessage(error), /blocked.*adapter.*1 s.*DEPTH_ZERO_SELF_SIGNED_CERT/);
            assert.doesNotMatch(safeMessage(error), /private|secret|429/);
            return true;
        });
        assert.equal(calls.length, 0);
        const box = setup('<BlockTime>120</BlockTime>');
        await assert.rejects(box.client.api('overview'), /blocked.*FRITZ!OS BlockTime.*120 s/);
        await assert.rejects(box.client.api('overview'), /blocked.*FRITZ!OS BlockTime/);
        assert.equal(box.calls.length, 1);
        const limited = setup(new Response('private', { status: 429, headers: { 'Retry-After': '90' } }));
        await assert.rejects(limited.client.api('overview'), /HTTP 429/);
        await assert.rejects(limited.client.api('overview'), /blocked.*Retry-After.*90 s/);
        assert.equal(limited.calls.length, 1);
    });
    it('labels transport, authentication and parsing failures without exposing raw inputs', async () => {
        for (const [code, expected] of [
            ['ECONNREFUSED', 'ECONNREFUSED'],
            ['ENOTFOUND', 'ENOTFOUND'],
            ['private', 'network request failed'],
        ]) {
            const { client } = setup();
            client.request = async () => {
                throw Object.assign(new Error('secret'), { cause: { code } });
            };
            await assert.rejects(client.api('overview'), error => {
                assert.ok(safeMessage(error).includes(expected));
                assert.doesNotMatch(safeMessage(error), /secret|private|gateway.invalid/);
                return true;
            });
        }
        const { client } = setup(challenge, session, '<html>private');
        await assert.rejects(client.api('overview'), /overview.*invalid JSON/);
        await assert.rejects(
            setup(challenge, '<SID>0000000000000000</SID><BlockTime>40</BlockTime>').client.login(),
            /rejected.*BlockTime.*40 s/,
        );
    });
});
