'use strict';

const { describe, it } = require('mocha');
const assert = require('node:assert/strict');
const { getRestTemperatures } = require('../lib/rest-devices');
const { temperatureRows } = require('./rest-live');

const url = 'https://fritz.box';
const sid = '0123456789abcdef';

describe('REST temperature diagnostics', () => {
    it('reads the temperature interface of physical units only', async () => {
        const interfaces = {
            temperatureInterface: { state: 'valid', celsius: 0, lastInfoTime: 1700000000 },
            humidityInterface: { lastInfoTime: 1699999999 },
        };
        const readings = await getRestTemperatures(url, sid, async (endpoint, options) => {
            assert.equal(String(endpoint), 'https://fritz.box/api/v0/smarthome/overview/units');
            assert.equal(options?.method, 'GET');
            assert.equal(new Headers(options?.headers).get('Authorization'), 'AVM-SID ' + sid);
            return Response.json([
                { UID: 'parent-1', deviceUid: 'parent', name: 'private', isConnected: true, interfaces },
                { UID: 'group', isGroupUnit: true, interfaces },
                { UID: 'other', interfaces: { thermostatInterface: { lastInfoTime: 1 } } },
                { UID: 'empty' },
            ]);
        });
        assert.deepEqual(readings, [
            { UID: 'parent-1', deviceUid: 'parent', isConnected: true, ...interfaces.temperatureInterface },
        ]);
        assert.deepEqual(temperatureRows([{ UID: 'parent', productName: 'Thermo' }], readings, 1700000010900), [
            {
                productName: 'Thermo',
                isConnected: true,
                state: 'valid',
                celsius: 0,
                lastInfoTime: 1700000000,
                Alter_s: 10,
            },
        ]);
    });

    it('never substitutes connection or poll times for missing, null or zero sensor timestamps', async () => {
        const units = ['c', 'b', 'a'].map((UID, index) => ({
            UID,
            deviceUid: 'parent',
            isConnected: false,
            interfaces: { temperatureInterface: { lastInfoTime: [0, null, undefined][index] } },
        }));
        const readings = await getRestTemperatures(url, sid, async () => Response.json(units));
        const rows = temperatureRows([{ UID: 'parent', lastConnectionTime: 1700000000 }], readings);
        assert.deepEqual(
            rows.map(row => row.lastInfoTime),
            [undefined, null, 0],
        );
        assert.ok(rows.every(row => row.Alter_s === undefined && row.isConnected === false));
    });

    it('rejects invalid unit lists', async () => {
        await assert.rejects(
            getRestTemperatures(url, sid, async () => Response.json([{ error: 'failed' }])),
            /invalid unit list/,
        );
    });
});
