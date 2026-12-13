'use strict';

const assert = require('node:assert/strict');
const { mock } = require('node:test');
const { describe, it, afterEach } = require('mocha');
const { parseArguments, createClient, overviewRows, rightsLine } = require('./rest-live');

const origin = 'http://gateway.example';

describe('REST live test login', () => {
    afterEach(() => mock.restoreAll());

    it('does not interpret the temperature flag as a username', () => {
        assert.deepEqual(parseArguments([origin, '--temperatures']), { url: origin, username: '', temperatures: true });
        assert.deepEqual(parseArguments([origin]), { url: origin, username: '', temperatures: false });
        assert.deepEqual(parseArguments([origin, 'user', '--temperatures']), {
            url: origin,
            username: 'user',
            temperatures: true,
        });
        assert.throws(() => parseArguments([origin, '--unknown']));
    });

    it('prints only selected rights and keeps --rights separate from device queries', () => {
        assert.ok(parseArguments([origin, 'user', '--rights']).rights);
        assert.equal(parseArguments([origin, '--rights']).username, '');
        assert.throws(() => parseArguments([origin, '--overview', '--rights']));
        assert.throws(() => parseArguments([origin, '--temperatures', '--rights']));
        assert.equal(
            rightsLine({ HomeAuto: 2, App: 1, NAS: 2, unknown: 'private' }),
            'Sitzungsrechte – HomeAuto=2 | BoxAdmin=– | App=1',
        );
        assert.equal(rightsLine({ BoxAdmin: 2 }), 'Sitzungsrechte – HomeAuto=– | BoxAdmin=2 | App=–');
    });
    it('checks the new session mapping without control requests or identifiers', async () => {
        assert.ok(parseArguments([origin, '--overview']).overview);
        const unit = {
            name: 'private',
            ain: '01234 1234567',
            UID: 'unit-id',
            unitType: 'avmThermostat',
            isConnected: true,
            interfaces: {
                thermostatInterface: { state: 'valid', setPointTemperature: { mode: 'temperature', celsius: 22 } },
            },
        };
        const requests = [];
        const rows = await overviewRows({
            api: async (...args) => {
                requests.push(args);
                return args[0] === 'overview'
                    ? { devices: [], units: [unit] }
                    : {
                          UID: unit.UID,
                          interfaces: {
                              thermostatInterface: { temperatureOffset: { sensorMode: 'internal', internalOffset: 0 } },
                          },
                      };
            },
        });
        assert.deepEqual(requests, [['overview'], ['configuration/units/unit-id']]);
        assert.equal(rows[0].offset, 0);
        assert.equal(rows[0].tsoll, 22);
        assert.doesNotMatch(JSON.stringify(rows), /private|unit-id|01234/);
    });
    it('retains the original login transport for named users', () => {
        const client = createClient(origin, 'user', 'test-only');
        assert.equal(client.username, 'user');
        assert.equal(client.send_response, require('fritzdect-aha-nodejs').Fritz.prototype.send_response);
    });

    it('uses the original challenge handler with an empty username and no plaintext password', async () => {
        const client = createClient(origin, '', 'test-only');
        const challenge = '2$10$1234$10$abcd';
        client.get_login_state = async () => ({ challenge, pbkf2: true, blocktime: 0 });
        const post = mock.method(
            globalThis,
            'fetch',
            async () => new Response('<SessionInfo><SID>0123456789abcdef</SID></SessionInfo>'),
        );
        await client.get_sid(origin, client.username, client.password, true);
        assert.equal(client.sid, '0123456789abcdef');
        assert.equal(post.mock.callCount(), 1);
        const [url, options] = post.mock.calls[0].arguments;
        assert.equal(String(url), origin + '/login_sid.lua?version=2');
        assert.equal(options?.method, 'POST');
        assert.equal(options?.redirect, 'error');
        assert.ok(options?.body instanceof URLSearchParams);
        assert.equal(options.body.get('username'), '');
        assert.equal(options.body.get('response'), client.calculate_pbkdf2_response(challenge, 'test-only'));
        assert.ok(!options.body.toString().includes('test-only'));
    });

    it('rejects a failed login without retrying', async () => {
        const client = createClient(origin, '', 'test-only');
        const post = mock.method(globalThis, 'fetch', async () => new Response('<SID>0000000000000000</SID>'));
        await assert.rejects(client.send_response(origin, '', 'test'), /rejected/);
        assert.equal(post.mock.callCount(), 1);
        assert.equal(client.sid, null);
    });
});
