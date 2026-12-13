'use strict';

const { describe, it } = require('mocha');
const assert = require('node:assert/strict');
const { getRestDevices } = require('../lib/rest-devices');

const baseUrl = 'https://fritz.box:8443/';
const sid = '0123456789abcdef';

describe('REST device diagnostics', () => {
    it('uses the existing session only in the header and keeps zero and false', async () => {
        const device = {
            UID: '12345 6789012',
            ain: '12345 6789012',
            name: 'Room',
            productName: 'FRITZ!DECT 301',
            isConnected: false,
            lastConnectionTime: 0,
        };
        const result = await getRestDevices(baseUrl, sid, async (url, options) => {
            assert.equal(String(url), 'https://fritz.box:8443/api/v0/smarthome/overview/devices');
            assert.ok(options);
            const headers = new Headers(options.headers);
            assert.equal(options.method, 'GET');
            assert.equal(headers.get('Authorization'), `AVM-SID ${sid}`);
            assert.equal(headers.get('Accept'), 'application/json');
            assert.equal(options.redirect, 'error');
            assert.ok(options.signal instanceof AbortSignal);
            return Response.json([
                { ...device, pushMail: { recipient: 'private@example.org' }, radioBaseSerial: 'xyz' },
            ]);
        });
        assert.deepEqual(result, [device]);
    });

    it('leaves a missing connection time unknown and preserves a supplied timestamp', async () => {
        const devices = [{ UID: '1' }, { UID: '2', lastConnectionTime: 1700000000 }];
        const result = await getRestDevices(baseUrl, sid, async () => Response.json(devices));
        assert.deepEqual(JSON.parse(JSON.stringify(result)), devices);
    });

    it('accepts a FRITZ!Box without devices', async () => {
        assert.deepEqual(await getRestDevices('http://fritz.box', sid, async () => Response.json([])), []);
    });

    it('rejects invalid sessions and unsafe URLs before making any request', async () => {
        for (const invalid of [null, undefined, '0000000000000000', 'some text']) {
            await assert.rejects(getRestDevices(baseUrl, invalid, assert.fail), /no active/);
        }
        for (const url of ['ftp://fritz.box', 'http://user:pw@fritz.box']) {
            await assert.rejects(getRestDevices(url, sid, assert.fail), /invalid FRITZ!Box URL/);
        }
    });

    it('rejects HTTP errors, login pages, and malformed device lists', async () => {
        for (const status of [401, 403, 404, 500]) {
            await assert.rejects(
                getRestDevices(baseUrl, sid, async () => new Response('private', { status })),
                {
                    message: `REST: HTTP ${status}`,
                },
            );
        }
        await assert.rejects(
            getRestDevices(baseUrl, sid, async () => new Response('<html>')),
            SyntaxError,
        );
        for (const invalid of [{}, [null], [{ UID: '' }], [{ error: 'Login required' }]]) {
            await assert.rejects(
                getRestDevices(baseUrl, sid, async () => Response.json(invalid)),
                /invalid device list/,
            );
        }
    });
});
