'use strict';
const assert = require('node:assert/strict');
const { describe, it } = require('mocha');
const { channels, fieldsFor, configurationFields } = require('../lib/rest-model');
const { command } = require('../lib/rest-commands');
const { statisticsValues } = require('../lib/rest-statistics');

const thermostat = () => ({
    UID: 'test 1-0',
    ain: '01234 0000001-0',
    deviceUid: 'parent',
    isConnected: true,
    interfaces: {
        thermostatInterface: {
            state: 'valid',
            setPointTemperature: { mode: 'temperature', celsius: 19.5 },
            comfortTemperature: { mode: 'temperature', celsius: 19.5 },
            thermostatState: 'noError',
            boost: { enabled: false, endTime: null },
        },
        temperatureInterface: { state: 'valid', celsius: 18.5 },
    },
});
const model = unit =>
    [
        ...channels(
            {
                devices: [{ UID: 'parent', isConnected: true, lastConnectionTime: 123, batteryValue: 0 }],
                units: [unit],
            },
            {},
        ).values(),
    ][0];
describe('REST states', () => {
    it('formats the next change in the configured time zone and preserves the numeric target', () => {
        const unit = thermostat();
        Object.assign(unit.interfaces.thermostatInterface, {
            nextChange: { changeTime: 1797249600, temperatureChange: { mode: 'temperature', celsius: 21.5 } },
        });
        const ch = model(unit);
        const fields = fieldsFor(ch, { timeZone: 'Europe/Berlin' }, null);
        assert.equal(fields.endperiod.val, '14.12.2026 13:00');
        assert.equal(fields.tchange.val, 21.5);
        assert.equal(fieldsFor(ch, { timeZone: 'UTC' }, null).endperiod.val, '14.12.2026 12:00');
    });
    it('matches on AIN, keeps the full resource UID and separates both clocks', () => {
        const unit = thermostat(),
            ch = model(unit);
        assert.equal(ch.key, 'DECT_012340000001-0');
        assert.equal(ch.uid, 'test%201-0');
        const fields = fieldsFor(ch, {}, null);
        assert.equal(fields.tsoll.val, 19.5);
        assert.equal(fields.operationmode.val, 'Comfort');
        assert.equal(fields.tist.val, 18.5);
        assert.equal(fields.battery.val, 0);
        assert.equal(fields.lastConnectionTime.val, 123);
        assert.equal(fields.lastInfoTime.val, null);
        Object.assign(unit.interfaces.temperatureInterface, { lastInfoTime: 125 });
        assert.equal(fieldsFor(ch, {}, null).lastInfoTime.val, 125);
        unit.interfaces.temperatureInterface.state = 'notConnected';
        assert.equal(fieldsFor(ch, {}, null).celsius.val, undefined);
        unit.isConnected = false;
        assert.equal(fieldsFor(ch, {}, null).tsoll.val, undefined);
        assert.equal(fieldsFor(ch, {}, null).present.val, false);
    });
    it('uses the group unit for control, respects its temperature range and keeps indefinite end times unknown', async () => {
        const unit = thermostat();
        Object.assign(unit, { isGroupUnit: true });
        Object.assign(unit.interfaces.thermostatInterface, {
            boost: { enabled: true, endTime: -1 },
            temperatureRangeLock: { isTemperatureLock: true, minimum: { celsius: 10 }, maximum: { celsius: 25 } },
        });
        const ch = [
            ...channels(
                { devices: [], units: [unit], groups: [{ unitUid: unit.UID, memberUnitUids: ['other'] }] },
                {},
            ).values(),
        ][0];
        const fields = fieldsFor(ch, {}, null);
        assert.equal(fields.memberUnitUids.val, '["other"]');
        assert.equal(fields.boostactiveendtime.val, null);
        const api = async (path, method) => {
            assert.equal(method, undefined);
            return unit;
        };
        await assert.rejects(
            command(api, ch, 'tsoll', 26, async () => null),
            /temperature lock/,
        );
    });

    it('rejects ambiguous targets and honors exclusions', () => {
        const item = thermostat();
        assert.throws(() => channels({ devices: [], units: [item, { ...item, UID: 'other' }] }, {}), /ambiguous/);
        assert.equal(
            channels(
                { devices: [], units: [], templates: [item], triggers: [item] },
                { exclude_templates: true, exclude_routines: true },
            ).size,
            0,
        );
        assert.equal(channels({ devices: [], units: [{ ...item, ain: 'a.b' }] }, {}).size, 0);
    });
    it('maps meter units and newest-first statistics by period', () => {
        const unit = {
            ...thermostat(),
            interfaces: { multimeterInterface: { state: 'valid', power: 1120, voltage: 230000, energy: 100 } },
        };
        const fields = fieldsFor(model(unit), {}, null);
        assert.equal(fields.power.val, 1.12);
        assert.equal(fields.voltage.val, 230);
        const row = (period, values) => ({ period, values, statisticsState: 'valid', interval: 10 });
        const data = statisticsValues(
            {
                energies: [row('month', [1, 2, 4]), row('week', [999]), row('twoYears', [10, 20, 40])],
                powers: [row('hour', [0, 200])],
            },
            new Date(2026, 0, 2),
        );
        assert.equal(data['energy_stats.energy_mtd'], 3);
        assert.equal(data['energy_stats.energy_ytd'], 10);
        assert.equal(data['power_stats.stats'], '[0,200]');
        assert.equal(data['power_stats.datatime'], undefined);
    });
});
describe('REST controls', () => {
    const setup = () => {
        const unit = thermostat();
        const ch = model(unit);
        const writes = [];
        const api = async (path, method, payload) => {
            if (method) writes.push({ path, method, payload });
            return unit;
        };
        const send = (dp, val) => command(api, ch, dp, val, async key => (key === 'tsoll' ? 19.5 : 5));
        return { unit, ch, writes, send };
    };
    it('sends one partial update per control and respects locks', async () => {
        const { unit, writes, send } = setup();
        await send('tsoll', 20);
        assert.deepEqual(writes[0], {
            path: 'overview/units/test%201-0',
            method: 'PUT',
            payload: {
                interfaces: { thermostatInterface: { setPointTemperature: { mode: 'temperature', celsius: 20 } } },
            },
        });
        await send('setmodeoff', true);
        await send('setmodeon', true);
        await send('setmodeauto', true);
        await send('boostactive', true);
        await send('windowopenactiv', false);
        assert.deepEqual(
            writes.slice(1, 4).map(w => w.payload.interfaces.thermostatInterface.setPointTemperature.mode),
            ['off', 'on', 'temperature'],
        );
        assert.ok(
            Math.abs(writes[4].payload.interfaces.thermostatInterface.boost.endTime - Date.now() / 1000 - 300) < 2,
        );
        assert.deepEqual(writes[5].payload.interfaces.thermostatInterface.windowOpenMode, { enabled: false });
        await assert.rejects(send('tsoll', 18.25));
        unit.interfaces.thermostatInterface.isLockedDeviceApi = true;
        await assert.rejects(send('tsoll', 18));
        unit.isConnected = false;
        await assert.rejects(send('tsoll', 18));
        assert.equal(writes.length, 6);
    });
    it('does not send unrelated configuration and checks the actual offset', async () => {
        const { ch, unit } = setup();
        const offset = { sensorMode: 'internal', internalOffset: 1 };
        const config = {
            UID: unit.UID,
            timer: { weekly: [] },
            interfaces: { thermostatInterface: { temperatureOffset: offset } },
        };
        const writes = [];
        const api = async (path, method, body) => {
            if (method) writes.push({ path, body });
            return path.startsWith('configuration') ? config : unit;
        };
        const send = val => command(api, ch, 'offset', val, async () => null);
        await assert.rejects(send(-1.5), /not confirmed/);
        assert.deepEqual(writes, [
            {
                path: 'configuration/units/test%201-0',
                body: {
                    interfaces: {
                        thermostatInterface: { temperatureOffset: { sensorMode: 'internal', internalOffset: -1.5 } },
                    },
                },
            },
        ]);
        offset.internalOffset = -1.5;
        assert.deepEqual(await send(-1.5), { offset: -1.5 });
        offset.sensorMode = 'external';
        assert.ok(!('write' in configurationFields(config, true).offset));
        await assert.rejects(send(2), /unavailable/);
        await assert.rejects(send(5.5));
        assert.equal(writes.length, 1);
    });
    it('routes switches, blinds and lights by interface', async () => {
        const { unit, writes, send } = setup();
        const valid = { state: 'valid' };
        Object.assign(unit.interfaces, {
            onOffInterface: valid,
            blindInterface: valid,
            levelControlInterface: valid,
            colorControlInterface: { ...valid, hsColor: { hue: 30, saturation: 45 } },
        });
        await send('state', false);
        await send('blindsopen', true);
        await send('blindsstop', true);
        await send('blindsclose', true);
        await send('levelpercentage', 100);
        assert.deepEqual(await send('level', 128), { level: 128, levelpercentage: 50 });
        Object.assign(unit.interfaces, { levelControlInterface: { state: 'valid', level: 75 } });
        const fields = fieldsFor(model(unit), {}, null);
        assert.equal(fields.level.val, 191);
        assert.equal(fields.levelpercentage.val, 75);
        await send('unmapped_saturation', 100);
        await send('temperature', 3000);
        assert.deepEqual(
            writes.map(w => w.payload.interfaces),
            [
                { onOffInterface: { active: false } },
                { blindInterface: { blindAction: 'moveUp' } },
                { blindInterface: { blindAction: 'stop' } },
                { blindInterface: { blindAction: 'moveDown' } },
                { levelControlInterface: { level: 100 } },
                { levelControlInterface: { level: 50 } },
                { colorControlInterface: { hsColor: { hue: 30, saturation: 100 } } },
                { colorControlInterface: { colorTemperature: 3000 } },
            ],
        );
    });
    it('only marks the percentage of a light as a dimmer (#708)', () => {
        for (const kind of ['colorControlInterface', 'blindInterface']) {
            const ch = model({
                UID: 'foo',
                ain: '01234 0000002',
                isConnected: true,
                interfaces: { levelControlInterface: { state: 'valid', level: 50 }, [kind]: { state: 'valid' } },
            });
            const fields = fieldsFor(ch, {}, null);
            assert.equal(fields.levelpercentage.role, kind === 'blindInterface' ? 'level' : 'level.dimmer');
            assert.equal(fields.level.role, 'level');
            assert.equal(fields.level.val, 128);
        }
    });
    it('keeps free colors separate from palettes and sends zero without toggling power', async () => {
        const { unit, ch, writes, send } = setup();
        const preset = { hueFromPalette: 90, saturationFromPalette: 200, presetId: 0 };
        Object.assign(ch, { palette: [preset] });
        Object.assign(unit.interfaces, {
            colorControlInterface: {
                state: 'valid',
                activeHsColorPreset: preset,
                hsColor: { hue: 30, saturation: 40 },
                currentColorMode: 'hueSaturation',
                supportedColorModes: ['hueSaturation'],
            },
        });
        const fields = fieldsFor(ch, {}, null);
        assert.equal(fields.colorPresetId.val, 0);
        assert.equal(fields.hue.val, 90);
        assert.equal(fields.unmapped_hue.val, 30);
        assert.equal(fields.supportedColorModes.val, '["hueSaturation"]');
        await send('unmapped_saturation', 0);
        await send('unmapped_hue', 0);
        await send('hue', 90);
        assert.deepEqual(
            writes.map(w => w.payload.interfaces),
            [
                { colorControlInterface: { hsColor: { hue: 30, saturation: 0 } } },
                { colorControlInterface: { hsColor: { hue: 0, saturation: 40 } } },
                { colorControlInterface: { activeHsColorPreset: { presetId: 0 } } },
            ],
        );
    });
    it('recognizes dimmable lights without a color interface and keeps button event times separate', () => {
        const item = {
            UID: 'a',
            ain: 'a',
            isConnected: true,
            unitType: 'dimmableLight',
            interfaces: {
                levelControlInterface: { state: 'valid', level: 0 },
                buttonInterface: { state: 'valid', lastEventTime: 1234 },
            },
        };
        const fields = fieldsFor(model(item), {}, null);
        assert.equal(fields.levelpercentage.role, 'level.dimmer');
        assert.equal(fields.lastEventTime.val, 1234);
        assert.equal(fields.lastpressedtimestamp.val, String(new Date(1234000)));
        item.interfaces.buttonInterface.lastEventTime = 0;
        assert.equal(fieldsFor(model(item), {}, null).lastEventTime.val, null);
    });
    it('distinguishes supply and feed-in meters, timestamps and status without exposing meter IDs', () => {
        for (const [unitType, direction] of [
            ['avmMeter', 'supply'],
            ['avmMeterFeedIn', 'feedIn'],
        ]) {
            const interfaces = {
                multimeterInterface: {
                    state: 'valid',
                    energy: 0,
                    power: -2000,
                    lastInfoTimeEnergy: 1500,
                    lastInfoTimePower: 1200,
                    lastInfoTimeCurrent: null,
                },
                smartmeterInterface: {
                    state: 'valid',
                    smartmeterState: ['reducedResolution'],
                    smartmeterId: 'private-id',
                },
            };
            const ch = model({ UID: 'a', ain: 'a', unitType, interfaces, isConnected: true });
            const fields = fieldsFor(ch, {}, null);
            assert.equal(fields.meterDirection.val, direction);
            assert.equal(fields.energy.val, 0);
            assert.equal(fields.power.val, -2);
            assert.equal(fields.lastInfoTimeEnergy.val, 1500);
            assert.equal(fields.lastInfoTimePower.val, 1200);
            assert.equal(fields.lastInfoTimeCurrent.val, null);
            assert.equal(fields.lastInfoTimeVoltage.val, null);
            assert.equal(fields.smartmeterState.val, '["reducedResolution"]');
            assert.ok(!JSON.stringify(fields).includes('private-id'));
            interfaces.multimeterInterface.state = 'notConnected';
            assert.equal(fieldsFor(ch, {}, null).energy.val, undefined);
        }
    });
    it('weights saturation and skips ambiguous or missing presets', () => {
        const { nearestColor } = require('../lib/rest-palette');
        const preset = (presetId, hueFromPalette, saturationFromPalette) => ({
            presetId,
            hueFromPalette,
            saturationFromPalette,
        });
        const palette = [
            preset(3, 350, 0),
            preset(4, 1, 100),
            preset(2, 90, 0),
            preset(1, 1, 0),
            preset(1, 5, 0),
            null,
        ];
        assert.equal(nearestColor('{"hue":1,"saturation":0}', palette).presetId, 2);
        assert.equal(nearestColor('{"hue":1,"saturation":85}', palette).presetId, 4);
        assert.throws(() => nearestColor('{"hue":1,"saturation":10}', [preset(-1, 5, 5)]));
        assert.throws(() => nearestColor('{"hue":1,"saturation":256}', palette));
    });
});
