'use strict';
const assert = require('node:assert/strict');
const { describe, it } = require('mocha');
const { RestClient, RestHttpError } = require('../lib/rest-client');
const { channels } = require('../lib/rest-model');
const { command } = require('../lib/rest-commands');
const { readUnit } = require('../lib/rest-unit');
const { overviewRows } = require('./rest-live');

const unit = {
    UID: '01234 0000001-1',
    ain: '01234 0000001-1',
    isConnected: true,
    unitType: 'avmThermostat',
    interfaces: {
        thermostatInterface: { state: 'valid', temperatureOffset: { sensorMode: 'internal', internalOffset: 1 } },
    },
};
const overview = { devices: [], units: [unit] };
const channel = () => [...channels(overview, {}).values()][0];
const compact = '012340000001-1';
const encoded = '01234%200000001-1';

describe('DECT REST unit addressing', () => {
    it('compares paths on HTTP 400 without printing the UID, SID or error text', async () => {
        const calls = [];
        const client = new RestClient({ Url: 'http://example.invalid', Password: 'test' }, async (url, options) => {
            assert.ok(url instanceof URL);
            assert.ok(options);
            calls.push([options.method, url.pathname]);
            if (url.pathname.endsWith('/overview')) return Response.json(overview);
            if (url.pathname.endsWith('/configuration/units/' + encoded)) {
                return Response.json({ errors: [{ code: 123, field: unit.UID, message: 'private' }] }, { status: 400 });
            }
            return Response.json(unit);
        });
        client.sid = '0000000000000001';
        const rows = await overviewRows(client);
        assert.equal(rows[0].configUID, '%20:400(123) → kompakt:OK');
        assert.equal(rows[0].unitUID, '%20:OK');
        assert.equal(rows[0].offset, 1);
        assert.doesNotMatch(JSON.stringify(rows), /01234|private|0000000000000001/);
        assert.deepEqual(calls, [
            ['GET', '/api/v0/smarthome/overview'],
            ['GET', '/api/v0/smarthome/configuration/units/' + encoded],
            ['GET', '/api/v0/smarthome/configuration/units/' + compact],
            ['GET', '/api/v0/smarthome/overview/units/' + encoded],
        ]);
    });

    it('recognizes 3001 without trying another UID or losing the overview', async () => {
        const paths = [];
        const client = new RestClient({ Url: 'http://example.invalid', Password: 'test' }, async (url, options) => {
            assert.ok(url instanceof URL);
            assert.equal(options?.method, 'GET');
            paths.push(url.pathname);
            if (url.pathname.endsWith('/overview')) return Response.json(overview);
            if (url.pathname.includes('/configuration/')) {
                return Response.json(
                    { errors: [{ code: 3001, message: 'private', field: unit.UID }] },
                    { status: 400 },
                );
            }
            return Response.json(unit);
        });
        client.sid = '0000000000000001';
        const [row] = await overviewRows(client);
        assert.equal(row.configUID, '%20:400(3001)');
        assert.equal(row.unitUID, '%20:OK');
        assert.equal(row.offset, 'Zugriff verweigert (3001)');
        assert.equal(row.online, true);
        assert.deepEqual(paths, [
            '/api/v0/smarthome/overview',
            '/api/v0/smarthome/configuration/units/' + encoded,
            '/api/v0/smarthome/overview/units/' + encoded,
        ]);
        assert.doesNotMatch(JSON.stringify(row), /private|01234|0000000000000001/);
    });

    it('never sends an offset write after configuration permission denial', async () => {
        const calls = [];
        const api = async (path, method = 'GET') => {
            calls.push([method, path]);
            if (path.startsWith('configuration/')) throw new RestHttpError(400, 3001);
            return unit;
        };
        await assert.rejects(
            command(api, channel(), 'offsetSet', 2, async () => null),
            /permission denied.*3001/,
        );
        assert.deepEqual(calls, [
            ['GET', 'overview/units/' + encoded],
            ['GET', 'configuration/units/' + encoded],
        ]);
    });

    it('uses the verified configuration path once for PUT and again for readback', async () => {
        const ch = channel(),
            calls = [];
        const config = structuredClone(unit);
        const api = async (path, method = 'GET', body) => {
            calls.push([method, path]);
            if (path.startsWith('overview/')) return unit;
            if (path.endsWith(encoded)) throw new RestHttpError(400);
            if (method === 'PUT')
                config.interfaces.thermostatInterface.temperatureOffset =
                    body.interfaces.thermostatInterface.temperatureOffset;
            return config;
        };
        assert.deepEqual(await command(api, ch, 'offsetSet', -1, async () => null), { offset: -1, offsetSet: -1 });
        assert.deepEqual(calls, [
            ['GET', 'overview/units/' + encoded],
            ['GET', 'configuration/units/' + encoded],
            ['GET', 'configuration/units/' + compact],
            ['PUT', 'configuration/units/' + compact],
            ['GET', 'configuration/units/' + compact],
        ]);
    });

    it('does not retry a rejected write, even on HTTP 400', async () => {
        const calls = [];
        const api = async (path, method = 'GET') => {
            calls.push([method, path]);
            if (method === 'PUT' || !path.includes('+')) throw new RestHttpError(400);
            return unit;
        };
        await assert.rejects(
            command(api, channel(), 'tsoll', 20, async () => null),
            /400/,
        );
        assert.deepEqual(
            calls.map(c => c[0]),
            ['GET', 'GET', 'GET', 'PUT'],
        );
        assert.deepEqual(calls[3], ['PUT', 'overview/units/01234+0000001-1']);
    });

    it('fails closed on mismatched identity or a disconnected fallback response', async () => {
        for (const other of [{ UID: '01234 0000002-1' }, { ain: '01234 0000002-1' }, { isConnected: false }]) {
            const calls = [];
            const api = async (path, method = 'GET') => {
                calls.push(method);
                if (path.endsWith(encoded)) throw new RestHttpError(400);
                return { ...unit, ...other };
            };
            await assert.rejects(
                command(api, channel(), 'tsoll', 20, async () => null),
                /unexpected unit|disconnected/,
            );
            assert.deepEqual(calls, ['GET', 'GET']);
        }
    });

    it('never retries other errors, arbitrary UIDs, or mismatched AINs', async () => {
        for (const [status, item] of [
            [403, unit],
            [404, unit],
            [500, unit],
            [400, { ...unit, UID: 'other unit' }],
            [400, { ...unit, ain: '01234 0000003-1' }],
        ]) {
            assert.ok(typeof status === 'number');
            let count = 0;
            const ch = [...channels({ devices: [], units: [item] }, {}).values()][0];
            await assert.rejects(
                readUnit(
                    async () => {
                        count++;
                        throw new RestHttpError(status);
                    },
                    ch,
                    'configuration',
                ),
                RestHttpError,
            );
            assert.equal(count, 1);
        }
    });
});
