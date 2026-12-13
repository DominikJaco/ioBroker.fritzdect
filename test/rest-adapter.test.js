'use strict';
const assert = require('node:assert/strict');
const { mock } = require('node:test');
const { describe, it, afterEach } = require('mocha');
const proxyquire = require('proxyquire').noCallThru();
const { native } = require('../io-package.json');
const { items } = require('../admin/jsonConfig.json');
const createAdapter = proxyquire('../main', {
    '@iobroker/adapter-core': {
        Adapter: class {
            on() {}
        },
    },
});

const setup = async (config = {}) => {
    const adapter = createAdapter();
    const states = new Map();
    const objects = new Map();
    const requests = [];
    const replies = [];
    const warnings = [];
    const unit = {
        UID: 'x 1',
        ain: '00001 0000002',
        name: 'Radiator',
        isConnected: true,
        deviceUid: 'd',
        interfaces: {
            thermostatInterface: { state: 'valid', setPointTemperature: { mode: 'temperature', celsius: 21 } },
            temperatureInterface: { state: 'valid', celsius: 18 },
        },
    };
    const overview = {
        units: [unit],
        devices: [{ UID: 'd', name: 'Test', isConnected: true, pushMail: { recipient: 'private' } }],
        templates: [{ UID: 'template x', ain: 'tmp 1', name: 'test' }],
        triggers: [{ UID: 'tr1', ain: 'trg 1', enabled: true }],
    };
    const offset = { sensorMode: 'internal', internalOffset: 1 };
    const f = mock.method(globalThis, 'fetch', async (url, options) => {
        const { method, body } = options;
        assert.equal(url.origin, 'http://instance.invalid');
        const path = decodeURIComponent(url.pathname);
        if (path === '/login_sid.lua') {
            if (method === 'GET') return new Response('<Challenge>2$5$0102$5$0304</Challenge>');
            assert.equal(body.get('username'), '');
            return new Response('<SID>abcdef0123456789</SID>');
        }
        assert.equal(options.headers.Authorization, 'AVM-SID abcdef0123456789');
        const payload = body ? JSON.parse(body) : undefined;
        requests.push({ path, method, payload });
        if (path === '/api/v0/smarthome/overview') return Response.json(overview);
        if (path === '/api/v0/smarthome/overview/devices') return Response.json(overview.devices);
        if (path === '/api/v0/smarthome/configuration/units/x 1') {
            if (method === 'PUT') {
                Object.assign(offset, payload.interfaces.thermostatInterface.temperatureOffset);
                return new Response(null, { status: 204 });
            }
            return Response.json({ UID: 'x 1', interfaces: { thermostatInterface: { temperatureOffset: offset } } });
        }
        if (method === 'PUT' || method === 'POST') return new Response(null, { status: 204 });
        if (path === '/api/v0/smarthome/overview/units/x 1') return Response.json(unit);
        throw new Error('unexpected path');
    });
    Object.assign(adapter, {
        namespace: 'fritzdect.1',
        config: {
            ...native,
            fritz_rest: true,
            fritz_ip: 'http://instance.invalid',
            fritz_password: 'test',
            fritz_user: '',
            fritz_interval: 0,
            ...config,
        },
        log: { info() {}, debug() {}, warn: msg => warnings.push(msg), error: msg => warnings.push(msg) },
        getForeignObjectAsync: async () => ({ common: {} }),
        getObjectAsync: async id => objects.get(id),
        extendObjectAsync: async (id, patch) => Object.assign(objects.get(id).common, patch.common),
        setObjectNotExistsAsync: async (id, obj) => {
            if (!objects.has(id)) objects.set(id, obj);
        },
        setStateAsync: async (id, state) => states.set(id, state),
        setStateChangedAsync: async (id, state) => states.set(id, state),
        getStateAsync: async id => states.get(id),
        subscribeStates: pattern => assert.equal(pattern, '*'),
        setInterval: (callback, ms) => ({ callback, ms }),
        clearInterval() {},
        sendTo: (from, cmd, reply) => replies.push(reply),
        createFritzClient: () => assert.fail('unexpected AHA client'),
    });
    await adapter.onReady();
    const change = (name, val, ack = false) => adapter.onStateChange('fritzdect.1.' + name, { val, ack });
    const message = command =>
        adapter.onMessage({ from: 'admin', command, callback: {}, message: { url: 'https://other.invalid' } });
    return { f, adapter, requests, replies, warnings, objects, states, unit, overview, change, message, offset };
};
const root = 'DECT_000010000002.';
describe('REST mode in main.js', () => {
    afterEach(() => mock.restoreAll());
    it('is opt-in and keeps the instance paths and configured polling behavior', async () => {
        assert.equal(native.fritz_rest, false);
        assert.equal(items.fritz_rest.default, false);
        const { adapter, states, objects, requests, message, replies, change, warnings } = await setup();
        assert.deepEqual(warnings, []);
        assert.equal(adapter.polling, undefined);
        assert.equal(states.get(root + 'tsoll').val, 21);
        assert.equal(states.get(root + 'lastInfoTime').val, null);
        assert.ok(objects.get(root + 'offsetSet').common.write);
        assert.equal(objects.get(root + 'offset').common.write, false);
        assert.equal(states.get('info.connection').val, true);
        await change(root + 'tsoll', 20, true);
        await change(root + 'offset', 3);
        await adapter.onStateChange('fritzdect.0.' + root + 'tsoll', { val: 20, ack: false });
        assert.equal(requests.length, 2);
        await message('update');
        assert.equal(requests.length, 4);
        await message('restDevices');
        assert.deepEqual(replies[0], { result: true });
        assert.ok(!replies[1].result.includes('private'));
        await adapter.onUnload(() => {});
        assert.equal(states.get('info.connection').val, false);
    });
    it('acknowledges confirmed offsets, serializes writes and routes templates and routines', async () => {
        const { change, offset, states, requests, warnings } = await setup();
        await change(root + 'offsetSet', -1.5);
        assert.equal(offset.internalOffset, -1.5);
        assert.deepEqual(states.get(root + 'offset'), { val: -1.5, ack: true });
        await Promise.all([change(root + 'tsoll', 18), change(root + 'tsoll', 19)]);
        assert.deepEqual(states.get(root + 'tsoll'), { val: 19, ack: true });
        await change('template_tmp1.toggle', true);
        await change('routine_trg1.active', false);
        assert.deepEqual(warnings, []);
        assert.equal(states.get('template.lasttemplate').val, 'tmp1');
        assert.deepEqual(
            requests.filter(x => x.method !== 'GET').map(x => [x.method, x.path]),
            [
                ['PUT', '/api/v0/smarthome/configuration/units/x 1'],
                ['PUT', '/api/v0/smarthome/overview/units/x 1'],
                ['PUT', '/api/v0/smarthome/overview/units/x 1'],
                ['POST', '/api/v0/smarthome/overview/templates/template x'],
                ['PUT', '/api/v0/smarthome/overview/triggers/tr1'],
            ],
        );
    });
    it('keeps stale values out, avoids duplicate polls and refuses writes to removed devices', async () => {
        const { adapter, requests, change, states, unit, overview, objects } = await setup({
            fritz_interval: 60,
            fritz_exclude_templates: true,
            fritz_exclude_routines: true,
            fritz_writeonhyst: true,
        });
        assert.equal(adapter.polling.ms, 60000);
        assert.equal(objects.has('routine_trg1.active'), false);
        assert.equal(objects.has('template_tmp1.toggle'), false);
        unit.isConnected = false;
        unit.interfaces.temperatureInterface.celsius = 50;
        await Promise.all([adapter.update(), adapter.update()]);
        assert.equal(requests.length, 3);
        assert.equal(states.get(root + 'present').val, false);
        assert.equal(states.get(root + 'celsius').val, 18);
        await change(root + 'tsoll', 22);
        overview.units = [];
        await adapter.update();
        await change(root + 'tsoll', 21);
        assert.ok(requests.every(r => r.method === 'GET'));
    });
    it('does not reroute a queued command when a poll discovers a different UID', async () => {
        const { unit, adapter, change, requests, warnings } = await setup();
        unit.UID = 'replacement';
        await Promise.all([adapter.update(), change(root + 'tsoll', 20)]);
        assert.ok(requests.every(req => req.method === 'GET'));
        assert.ok(warnings.includes('REST: control unavailable'));
    });

    it('keeps other units usable and reports a configuration denial once until recovery', async () => {
        const { adapter, states, overview, unit, f, warnings, change } = await setup();
        const other = { ...unit, UID: 'x 2', ain: '00001 0000003' };
        overview.units.push(other);
        let denied = true;
        const methods = [];
        f.mock.mockImplementation(async (url, options) => {
            methods.push(options.method);
            if (url.pathname.endsWith('/overview')) return Response.json(overview);
            const target = url.pathname.endsWith('2') ? other : unit;
            if (denied && target === unit) return Response.json({ errors: [{ code: 3001 }] }, { status: 400 });
            return Response.json({
                UID: target.UID,
                interfaces: {
                    thermostatInterface: { temperatureOffset: { sensorMode: 'internal', internalOffset: 2 } },
                },
            });
        });
        await adapter.update();
        await adapter.update();
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /3001/);
        assert.equal(states.get('info.connection').val, true);
        assert.equal(states.get('DECT_000010000003.offset').val, 2);
        await change(root + 'offsetSet', -1);
        assert.ok(methods.every(m => m === 'GET'));
        denied = false;
        await adapter.update();
        assert.equal(states.get(root + 'offset').val, 2);
        denied = true;
        await adapter.update();
        assert.equal(warnings.length, 2);
    });

    it('does not acknowledge errors or fall back to AHA after REST failure', async () => {
        const { f, change, states, warnings, message, replies } = await setup();
        f.mock.mockImplementation(async () => new Response('private', { status: 500 }));
        await change(root + 'tsoll', 26);
        assert.equal(states.get(root + 'tsoll').val, 21);
        await message('update');
        assert.equal(states.get('info.connection').val, false);
        assert.equal(replies[0].result, false);
        assert.deepEqual(warnings, ['REST: HTTP 500', 'REST: HTTP 500']);
    });
    it('normalizes legacy lasttarget values on polls and commands (#322)', async () => {
        const { adapter, states, unit, change } = await setup();
        states.set(root + 'lasttarget', { val: '20.5', ack: true });
        Object.assign(unit.interfaces.thermostatInterface, { setPointTemperature: { mode: 'on' } });
        await adapter.update();
        assert.equal(states.get(root + 'tsoll').val, 20.5);
        await change(root + 'tsoll', 0);
        assert.equal(states.get(root + 'tsoll').val, 20.5);
        states.set(root + 'lasttarget', { val: 'bad', ack: true });
        await adapter.update();
        assert.equal(typeof states.get(root + 'tsoll').val, 'number');
    });
    it('clears obsolete temperatures when a preset switches off (#559)', async () => {
        const { adapter, states, unit } = await setup();
        const t = unit.interfaces.thermostatInterface;
        for (const target of [{ mode: 'temperature', celsius: 22 }, { mode: 'off' }]) {
            Object.assign(t, {
                comfortTemperature: target,
                reducedTemperature: target,
                nextChange: { temperatureChange: target },
            });
            await adapter.update();
            for (const dp of ['komfort', 'absenk', 'tchange'])
                assert.equal(states.get(root + dp).val, target.celsius ?? null);
        }
    });
    it('discards one immediate stale switch sample but accepts persistent changes (#308)', async () => {
        const { adapter, states, unit, change } = await setup();
        const sw = { state: 'valid', active: false };
        Object.assign(unit.interfaces, { onOffInterface: sw });
        await adapter.update();
        await change(root + 'state', true);
        await adapter.update();
        assert.equal(states.get(root + 'state').val, true);
        await adapter.update();
        assert.equal(states.get(root + 'state').val, false);
        await change(root + 'state', true);
        sw.active = true;
        await adapter.update();
        sw.active = false;
        await adapter.update();
        assert.equal(states.get(root + 'state').val, false);
    });
    it('updates generic lamp roles once and leaves custom roles alone', async () => {
        const { adapter, overview, objects } = await setup();
        for (const [ain, role] of [
            ['a', 'level'],
            ['b', 'custom'],
        ]) {
            const id = 'DECT_' + ain + '.levelpercentage';
            objects.set(id, { common: { role, name: 'kept' } });
            Object.assign(overview, {
                units: [
                    ...overview.units,
                    {
                        UID: ain,
                        ain,
                        isConnected: true,
                        interfaces: {
                            colorControlInterface: { state: 'valid' },
                            levelControlInterface: { state: 'valid', level: 50 },
                        },
                    },
                ],
            });
            await adapter.update();
            assert.deepEqual(objects.get(id).common, { name: 'kept', role: role === 'custom' ? role : 'level.dimmer' });
        }
    });
    it('tracks failed polls, limits repeated warnings and recovers on the next success', async () => {
        const { adapter, f, states, warnings, overview } = await setup({ fritz_interval: 5 });
        const last = states.get('info.lastSuccessfulPoll').val;
        assert.ok(last > 0);
        f.mock.mockImplementation(async () => new Response(null, { status: 503 }));
        for (let i = 1; i <= 3; i++) {
            adapter.polling.callback();
            await assert.rejects(adapter.update(), /503/);
            assert.equal(states.get('info.failedPolls').val, i);
            assert.equal(states.get('info.lastSuccessfulPoll').val, last);
            assert.equal(states.get('info.connection').val, false);
        }
        assert.equal(warnings.length, 1);
        f.mock.mockImplementation(async url =>
            Response.json(url.pathname.endsWith('/overview') ? overview : { UID: 'x 1' }),
        );
        await adapter.update();
        assert.equal(states.get('info.connection').val, true);
        assert.equal(states.get('info.failedPolls').val, 0);
    });
    it('exposes read-only weekly plans, including groups, without writes or inferred switch times', async () => {
        const { adapter, states, objects, overview, unit, change, f } = await setup();
        const weekly = [
            { time: 420, temperaturePreset: 'comfort' },
            { time: 1320, temperaturePreset: 'reduced' },
        ];
        const timer = { timerMode: 'weekly', weekly };
        Object.assign(unit, { isGroupUnit: true });
        Object.assign(unit.interfaces.thermostatInterface, {
            nextChange: { changeTime: 1800000000, temperatureChange: { mode: 'temperature', celsius: 21.5 } },
        });
        const methods = [];
        f.mock.mockImplementation(async (url, opts) => {
            methods.push(opts.method);
            return Response.json(url.pathname.endsWith('/overview') ? overview : { UID: unit.UID, timer });
        });
        await adapter.update();
        const path = root + 'timer.';
        for (const [dp, val] of Object.entries({
            weekly: JSON.stringify(weekly),
            mode: 'weekly',
            enabled: true,
            nextChange: 1800000000,
            nextTemperature: 21.5,
        })) {
            assert.equal(states.get(path + dp).val, val);
            assert.equal(objects.get(path + dp).common.write, false);
            await change(path + dp, val);
        }
        await change(root + 'offsetSet', 1);
        assert.deepEqual(methods, ['GET', 'GET']);
        timer.timerMode = 'disabled';
        timer.weekly = [];
        Object.assign(unit.interfaces.thermostatInterface, { nextChange: { changeTime: null } });
        await adapter.update();
        assert.equal(states.get(path + 'enabled').val, false);
        assert.equal(states.get(path + 'weekly').val, '[]');
        assert.equal(states.get(path + 'nextChange').val, null);
        assert.equal(states.get(path + 'nextTemperature').val, null);
        unit.isConnected = false;
        await adapter.update();
        assert.equal(states.get(path + 'weekly').val, null);
        assert.equal(states.get(path + 'enabled').val, null);
    });
    it('keeps the previous temperature separate from on/off modes and never writes on a poll', async () => {
        const { adapter, unit, states, requests, change } = await setup();
        const t = unit.interfaces.thermostatInterface;
        const val = key => states.get(root + key).val;
        for (const [mode, hkrmode] of [
            ['on', 2],
            ['off', 1],
        ]) {
            Object.assign(t, {
                setPointTemperature: { mode },
                comfortTemperature: { mode: 'on' },
                reducedTemperature: { mode: 'off' },
                nextChange: { changeTime: 1800000000, temperatureChange: { mode } },
            });
            await adapter.update();
            assert.equal(val('setPointMode'), mode);
            assert.equal(val('hkrmode'), hkrmode);
            assert.equal(val('setPointCelsius'), null);
            assert.equal(val('tsoll'), 21);
            assert.equal(val('timer.nextMode'), mode);
            assert.equal(val('timer.nextTemperature'), null);
            assert.equal(val('comfortMode'), 'on');
            assert.equal(val('reducedMode'), 'off');
        }
        assert.ok(requests.every(r => r.method === 'GET'));
        await change(root + 'hkrmode', 0);
        assert.equal(val('setPointCelsius'), 21);
        await change(root + 'setmodeon', true);
        assert.equal(val('setPointMode'), 'on');
        await change(root + 'setmodeoff', true);
        assert.equal(val('setPointMode'), 'off');
        await change(root + 'tsoll', 20.5);
        assert.equal(val('setPointCelsius'), 20.5);
        assert.equal(val('setPointMode'), 'temperature');
    });
    it('keeps boost, window, holiday and summer states separate from the set point', async () => {
        const { adapter, unit, states, change } = await setup();
        const t = unit.interfaces.thermostatInterface;
        const val = key => states.get(root + key).val;
        Object.assign(t, {
            isHolidayActive: true,
            isSummertimeActive: true,
            boost: { enabled: true, endTime: -1 },
            windowOpenMode: { enabled: true, endTime: 1800000000 },
        });
        await adapter.update();
        assert.equal(val('operationmode'), 'WindowOpen');
        assert.equal(val('boostEndTimeUnix'), null);
        assert.equal(val('windowOpenEndTimeUnix'), 1800000000);
        assert.equal(val('setPointCelsius'), 21);
        for (const [field, mode] of [
            ['windowOpenMode', 'Boost'],
            ['boost', 'Holiday'],
            ['isHolidayActive', 'Summer'],
            ['isSummertimeActive', 'Auto'],
        ]) {
            Object.assign(t, { [field]: field.startsWith('is') ? false : { enabled: false } });
            await adapter.update();
            assert.equal(val('operationmode'), mode);
        }
        await change(root + 'boostactive', true);
        assert.ok(val('boostEndTimeUnix') > Date.now() / 1000);
        await change(root + 'boostactive', false);
        assert.equal(val('boostEndTimeUnix'), null);
    });
    it('does not replace AHA blind mode with the last blind action or treat a closed contact as open', async () => {
        const { adapter, overview, objects, states } = await setup();
        const devices = ['aha', 'preview', 'new'].map(ain => ({
            ain,
            UID: ain,
            isConnected: true,
            interfaces: {
                blindInterface: { state: 'valid', blindAction: 'moveDown' },
                alertInterface: { state: 'valid', alerts: ['closed'] },
            },
        }));
        Object.assign(overview, { units: devices });
        states.set('DECT_aha.mode', { val: 'manuell', ack: true });
        objects.set('DECT_aha.mode', { common: { name: 'Blind Mode', role: 'info' } });
        objects.set('DECT_preview.mode', { common: { name: 'mode', role: 'text' } });
        await adapter.update();
        assert.equal(states.get('DECT_aha.mode').val, 'manuell');
        assert.equal(states.get('DECT_preview.mode').val, 'moveDown');
        assert.ok(!states.has('DECT_new.mode'));
        for (const { ain } of devices) {
            assert.equal(objects.get('DECT_' + ain).common.role, 'blinds');
            assert.equal(states.get('DECT_' + ain + '.blindAction').val, 'moveDown');
            assert.equal(states.get('DECT_' + ain + '.state').val, false);
        }
        devices[0].interfaces.alertInterface.alerts = ['open'];
        await adapter.update();
        assert.equal(states.get('DECT_aha.state').val, true);
    });
    it('retains the AHA control paths and types for a thermostat, group, blind, template and routine', async () => {
        const { adapter, objects, overview, unit, f, requests } = await setup();
        const group = {
            ...unit,
            isGroupUnit: true,
            UID: 'grp 1',
            ain: 'grp 1',
            unitType: 'thermostatGroup',
            interfaces: { thermostatInterface: unit.interfaces.thermostatInterface },
        };
        const blind = {
            UID: '01234 0000002-1',
            ain: '01234 0000002-1',
            isConnected: true,
            interfaces: {
                levelControlInterface: { state: 'valid', level: 50 },
                blindInterface: { state: 'valid', blindAction: 'stop' },
            },
        };
        Object.assign(overview, {
            units: [unit, group, blind],
            groups: [{ unitUid: group.UID, memberUnitUids: [unit.UID] }],
        });
        f.mock.mockImplementation(async (url, options) => {
            assert.equal(options.method, 'GET');
            if (url.pathname.endsWith('/overview')) return Response.json(overview);
            return Response.json({
                UID: decodeURIComponent(url.pathname.split('/').pop()),
                interfaces: {
                    thermostatInterface: {
                        adaptiveHeatingModeEnabled: true,
                        temperatureOffset: { sensorMode: 'internal', internalOffset: 1 },
                    },
                },
            });
        });
        await adapter.update();
        const controls = (prefix, numbers, booleans) => {
            for (const dp of [...numbers, ...booleans]) {
                const meta = objects.get(prefix + '.' + dp).common;
                assert.equal(meta.type, numbers.includes(dp) ? 'number' : 'boolean', dp);
                assert.equal(meta.write, true, dp);
            }
        };
        for (const channel of [root.slice(0, -1), 'DECT_grp1']) {
            assert.equal(objects.get(channel).common.role, 'thermo.heat');
            controls(
                channel,
                ['tsoll', 'hkrmode', 'boostactivetime', 'windowopenactivetime'],
                ['setmodeauto', 'setmodeoff', 'setmodeon', 'boostactive', 'windowopenactiv'],
            );
        }
        assert.equal(objects.has('DECT_grp1.offsetSet'), false);
        assert.equal(objects.get('DECT_grp1.adaptiveHeatingActive').common.write, false);
        controls('DECT_012340000002-1', ['level', 'levelpercentage'], ['blindsopen', 'blindsclose', 'blindsstop']);
        controls('template_tmp1', [], ['toggle']);
        controls('routine_trg1', [], ['active']);
        assert.ok(requests.every(r => r.method === 'GET'));
    });
    it('sends the closest color only on the opt-in path and keeps free color controls unchanged', async () => {
        const { adapter, overview, unit, states, objects, requests, change } = await setup();
        const palette = [
            { hueFromPalette: 1, saturationFromPalette: 255, presetId: 0 },
            { hueFromPalette: 300, saturationFromPalette: 255, presetId: 4 },
        ];
        Object.assign(overview, { globals: { avmPresets: { hsColorPalette: palette } } });
        const color = { state: 'valid', supportedColorModes: ['hueSaturation'], hsColor: { hue: 30, saturation: 255 } };
        Object.assign(unit.interfaces, { colorControlInterface: color });
        await adapter.update();
        assert.equal(objects.get(root + 'nearestColor').common.write, true);
        const target = JSON.stringify({ hue: 359, saturation: 255 });
        await change(root + 'nearestColor', target);
        assert.deepEqual(JSON.parse(states.get(root + 'nearestColor').val), { presetId: 0, hue: 1, saturation: 255 });
        await change(root + 'hue', 359);
        await change(root + 'nearestColor', 'not JSON');
        await change(root + 'nearestColor', '{"hue":360,"saturation":255}');
        color.supportedColorModes = ['temperature'];
        await change(root + 'nearestColor', target);
        color.supportedColorModes = ['hueSaturation'];
        palette.length = 0;
        await adapter.update();
        await change(root + 'nearestColor', target);
        assert.deepEqual(
            requests.filter(r => r.method === 'PUT').map(r => r.payload.interfaces),
            [
                { colorControlInterface: { activeHsColorPreset: { presetId: 0 } } },
                { colorControlInterface: { hsColor: { hue: 359, saturation: 255 } } },
            ],
        );
    });
});
