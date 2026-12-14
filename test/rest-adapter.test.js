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

const setup = async (
    config = {},
    initialObjects = new Map(),
    initialStates = new Map(),
    challenge = '<Challenge>2$5$0102$5$0304</Challenge>',
) => {
    const adapter = createAdapter();
    const states = initialStates;
    const objects = initialObjects;
    const requests = [];
    const replies = [];
    const warnings = [];
    const logs = [];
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
            if (method === 'GET') return new Response(challenge);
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
        log: {
            info: msg => logs.push(['info', msg]),
            debug: msg => logs.push(['debug', msg]),
            warn: msg => warnings.push(msg),
            error: msg => {
                logs.push(['error', msg]);
                warnings.push(msg);
            },
        },
        getForeignObjectAsync: async () => ({ common: {} }),
        getObjectAsync: async id => objects.get(id),
        getAdapterObjectsAsync: async () =>
            Object.fromEntries([...objects].map(([id, obj]) => ['fritzdect.1.' + id, obj])),
        extendObjectAsync: async (id, patch) => {
            const obj = objects.get(id);
            if (patch.common) Object.assign(obj.common, patch.common);
            if (patch.native) obj.native = { ...obj.native, ...patch.native };
        },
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
    return { f, adapter, requests, replies, logs, warnings, objects, states, unit, overview, change, message, offset };
};
const root = 'DECT_000010000002.';
describe('REST mode in main.js', () => {
    afterEach(() => mock.restoreAll());
    it('is opt-in and keeps the instance paths and configured polling behavior', async () => {
        assert.equal(native.fritz_rest, false);
        assert.equal(items.fritz_rest.default, false);
        const { adapter, states, objects, requests, message, replies, change, warnings } = await setup({
            fritz_rest_times: true,
        });
        assert.deepEqual(warnings, []);
        assert.equal(adapter.polling, undefined);
        assert.equal(states.get(root + 'tsoll').val, 21);
        assert.equal(states.get(root + 'lastInfoTime').val, null);
        assert.ok(objects.get(root + 'offset').common.write);
        assert.equal(objects.has(root + 'offsetSet'), false);
        assert.equal(states.get('info.connection').val, true);
        await change(root + 'tsoll', 20, true);
        await change(root + 'offsetSet', 3);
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
        await change(root + 'offset', -1.5);
        assert.equal(offset.internalOffset, -1.5);
        assert.deepEqual(states.get(root + 'offset'), { val: -1.5, ack: true, q: 0 });
        await change(root + 'tsoll', 18);
        await change(root + 'tsoll', 19);
        assert.deepEqual(states.get(root + 'tsoll'), { val: 19, ack: true, q: 0 });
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
        await change(root + 'offset', -1);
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
        assert.equal(states.get(root + 'lasttarget').val, 20.5);
        assert.ok(states.get(root + 'operationlist').val.endsWith('Comfort, Night'));
        await change(root + 'tsoll', 0);
        assert.equal(states.get(root + 'tsoll').val, 20.5);
        assert.equal(states.get(root + 'lasttarget').val, 20.5);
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
            assert.deepEqual(objects.get(id).common, {
                name: 'kept',
                role: role === 'custom' ? role : 'level.dimmer',
                min: 0,
                max: 100,
                type: 'number',
                read: true,
                write: true,
                unit: '%',
            });
        }
    });
    it('tracks failed polls, limits repeated warnings and recovers on the next success', async () => {
        const { adapter, f, states, warnings, overview } = await setup({
            fritz_rest_diagnostics: true,
            fritz_interval: 5,
        });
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
        const { adapter, states, objects, overview, unit, change, f } = await setup({
            fritz_rest_raw: true,
            fritz_rest_times: true,
        });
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
        const { adapter, unit, states, requests, change } = await setup({ fritz_rest_times: true });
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
        const { adapter, unit, states, change } = await setup({ fritz_rest_times: true });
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
        assert.equal(objects.get('DECT_grp1.adaptiveHeatingActive').common.write, true);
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
    it('reconciles persisted devices at startup and after an outage, without controlling them', async () => {
        const old = 'DECT_removed.present';
        const objects = new Map();
        objects.set(old, { type: 'state', common: { type: 'boolean', write: false } });
        const states = new Map();
        states.set(old, { val: true, ack: true });
        const { adapter, f, overview, change } = await setup({}, objects, states);
        assert.equal(states.get(old).val, false);
        const methods = [];
        let down = true;
        f.mock.mockImplementation(async (url, opts) => {
            methods.push(opts.method);
            return down ? new Response(null, { status: 503 }) : Response.json(overview);
        });
        await assert.rejects(adapter.update());
        assert.equal(states.get(root + 'present').val, true);
        await change(root + 'tsoll', 26);
        overview.units = [];
        down = false;
        await adapter.update();
        assert.equal(states.get(root + 'present').val, false);
        assert.equal(objects.get(root + 'tsoll').common.write, false);
        states.set(root + 'tsoll', { val: 26, ack: false });
        await change(root + 'tsoll', 26);
        assert.deepEqual(states.get(root + 'tsoll'), { val: null, ack: true, q: 0x41 });
        assert.deepEqual(methods, ['GET', 'GET']);
    });
    it('aligns managed metadata and leaves user attributes and unknown roles intact', async () => {
        const objects = new Map();
        const custom = { history: { enabled: true } };
        objects.set(root + 'tsoll', {
            type: 'state',
            native: { mine: true },
            common: {
                name: 'Custom',
                role: 'value.temperature',
                type: 'string',
                min: 4,
                max: 50,
                read: true,
                write: false,
                custom,
            },
        });
        objects.set(root + 'hkrmode', {
            type: 'state',
            common: { name: 'Mode', role: 'custom', type: 'number', states: { 0: 'old' } },
        });
        const { adapter } = await setup({}, objects);
        const t = objects.get(root + 'tsoll');
        assert.equal(t.common.type, 'number');
        assert.equal(t.common.write, true);
        assert.equal(t.common.min, 0);
        assert.equal(t.common.max, 40);
        assert.equal(t.common.role, 'level.temperature');
        assert.equal(t.common.name, 'Custom');
        assert.deepEqual(t.common.custom, custom);
        assert.equal(t.native.mine, true);
        assert.equal(objects.get(root + 'hkrmode').common.role, 'custom');
        assert.equal(objects.get(root + 'hkrmode').common.states[2], 'HEAT');
        const spy = mock.method(adapter, 'extendObjectAsync');
        await adapter.update();
        assert.equal(spy.mock.calls.length, 0);
    });
    it('marks failed commands, restores actual values without polling and resets failed buttons', async () => {
        const { unit, states, change, f } = await setup();
        const methods = [];
        f.mock.mockImplementation(async (url, opts) => {
            methods.push(opts.method);
            if (opts.method !== 'GET') return new Response(null, { status: 500 });
            return Response.json(unit);
        });
        states.set(root + 'tsoll', { val: 26, ack: false });
        await change(root + 'tsoll', 26);
        assert.deepEqual(states.get(root + 'tsoll'), { val: 21, ack: true, q: 0x41 });
        assert.deepEqual(methods, ['GET', 'PUT', 'GET']);
        await change('template_tmp1.toggle', true);
        assert.deepEqual(states.get('template_tmp1.toggle'), { val: false, ack: true, q: 0x41 });
        assert.equal(methods.filter(m => m === 'POST').length, 1);
        assert.ok(!states.has('template.lasttemplate'));
    });
    it('coalesces queued set points but executes repeated template events', async () => {
        const { change, requests } = await setup();
        await Promise.all([20, 21, 22, 23, 24, 25].map(val => change(root + 'tsoll', val)));
        await Promise.all([change('template_tmp1.toggle', true), change('template_tmp1.toggle', true)]);
        assert.deepEqual(
            requests
                .filter(r => r.method === 'PUT')
                .map(r => r.payload.interfaces.thermostatInterface.setPointTemperature.celsius),
            [25],
        );
        assert.equal(requests.filter(r => r.method === 'POST').length, 2);
    });
    it('preserves the last plan on permission failure, including empty schedules and recovery', async () => {
        const { adapter, states, unit, overview, objects, f } = await setup({ fritz_rest_raw: true });
        let denied = false;
        const timer = { timerMode: 'weekly', weekly: [{ time: 480, temperaturePreset: 'comfort' }] };
        f.mock.mockImplementation(async url => {
            if (url.pathname.endsWith('/overview')) return Response.json(overview);
            if (denied) return Response.json({ errors: [{ code: 3001 }] }, { status: 400 });
            return Response.json({
                UID: unit.UID,
                timer,
                interfaces: {
                    thermostatInterface: { temperatureOffset: { sensorMode: 'internal', internalOffset: 1 } },
                },
            });
        });
        await adapter.update();
        denied = true;
        await adapter.update();
        const path = root + 'timer.weekly';
        assert.equal(states.get(path).val, JSON.stringify(timer.weekly));
        assert.equal(states.get(path).q, 0x40);
        assert.equal(states.get(root + 'timer.enabled').val, true);
        assert.equal(objects.get(root + 'offset').common.write, false);
        denied = false;
        timer.weekly = [];
        await adapter.update();
        assert.equal(states.get(path).val, '[]');
        assert.equal(states.get(path).q, 0);
        assert.equal(objects.get(root + 'offset').common.write, true);
        denied = true;
        unit.UID = 'replacement';
        await adapter.update();
        assert.equal(states.get(path).val, null);
        assert.equal(states.get(path).q, 0);
        assert.equal(objects.get(root + 'offset').common.write, false);
    });
    it('checks supported color modes at discovery and again immediately before writing', async () => {
        const { adapter, unit, objects, change, requests } = await setup();
        const color = { state: 'valid', supportedColorModes: ['temperature'], hsColor: { hue: 30, saturation: 80 } };
        Object.assign(unit.interfaces, { colorControlInterface: color });
        await adapter.update();
        assert.equal(objects.get(root + 'hue').common.write, false);
        assert.equal(objects.get(root + 'temperature').common.write, true);
        color.supportedColorModes = ['hueSaturation'];
        await change(root + 'temperature', 3000);
        assert.ok(requests.every(r => r.method === 'GET'));
        await adapter.update();
        assert.equal(objects.get(root + 'temperature').common.write, false);
        assert.equal(objects.get(root + 'hue').common.write, true);
        Object.assign(unit.interfaces.thermostatInterface, { isLockedDeviceApi: true });
        await adapter.update();
        assert.equal(objects.get(root + 'tsoll').common.write, false);
        assert.equal(objects.get(root + 'offset').common.write, false);
    });
    it('does not coalesce set points across template actions', async () => {
        const { change, requests } = await setup();
        await Promise.all([
            change(root + 'tsoll', 18),
            change('template_tmp1.toggle', true),
            change(root + 'tsoll', 19),
        ]);
        assert.deepEqual(
            requests.filter(r => r.method !== 'GET').map(r => r.method),
            ['PUT', 'POST', 'PUT'],
        );
    });
    it('never restores an older set point over a new command arriving during readback', async () => {
        const { adapter, change, f, unit, states } = await setup();
        const writes = mock.method(adapter, 'setStateAsync');
        const reading = Promise.withResolvers();
        const resume = Promise.withResolvers();
        let puts = 0;
        f.mock.mockImplementation(async (url, opts) => {
            if (opts.method === 'PUT') return new Response(null, { status: ++puts === 1 ? 500 : 204 });
            if (puts === 1) {
                reading.resolve(undefined);
                await resume.promise;
            }
            return Response.json(unit);
        });
        const first = change(root + 'tsoll', 24);
        await reading.promise;
        const second = change(root + 'tsoll', 25);
        resume.resolve(undefined);
        await Promise.all([first, second]);
        assert.equal(puts, 2);
        assert.equal(writes.mock.calls.filter(call => call.arguments[0] === root + 'tsoll').length, 1);
        assert.deepEqual(states.get(root + 'tsoll'), { val: 25, ack: true, q: 0 });
    });
    it('keeps alerts read-only and uses the AHA role for switches', async () => {
        const { adapter, unit, objects } = await setup();
        Object.assign(unit.interfaces, { alertInterface: { state: 'valid', alerts: ['closed'] } });
        await adapter.update();
        assert.equal(objects.get(root + 'state').common.role, 'indicator');
        assert.equal(objects.get(root + 'state').common.write, false);
        Object.assign(unit.interfaces, { onOffInterface: { state: 'valid', active: true } });
        await adapter.update();
        assert.equal(objects.get(root + 'state').common.role, 'switch.light');
        assert.equal(objects.get(root + 'state').common.write, true);
    });
    it('suspends MAX and OFF during a temperature range lock and restores both on unlock', async () => {
        const { adapter, unit, objects, change, requests } = await setup();
        const lock = { isTemperatureLock: true, minimum: { celsius: 10 }, maximum: { celsius: 24 } };
        Object.assign(unit.interfaces.thermostatInterface, { temperatureRangeLock: lock });
        await adapter.update();
        for (const dp of ['setmodeon', 'setmodeoff']) {
            assert.equal(objects.get(root + dp).common.write, false);
            await change(root + dp, true);
        }
        await change(root + 'tsoll', 26);
        assert.ok(requests.every(r => r.method === 'GET'));
        await change(root + 'tsoll', 22);
        assert.equal(requests.filter(r => r.method === 'PUT').length, 1);
        lock.isTemperatureLock = false;
        await adapter.update();
        for (const dp of ['setmodeon', 'setmodeoff']) assert.equal(objects.get(root + dp).common.write, true);
    });
    it('initializes REST duration settings as numbers without issuing device commands', async () => {
        const { states, requests } = await setup({ fritz_boosttime: '0', fritz_windowtime: '15' });
        assert.equal(states.get(root + 'boostactivetime').val, 0);
        assert.equal(states.get(root + 'windowopenactivetime').val, 15);
        assert.ok(requests.every(r => r.method === 'GET'));
    });
    it('converts saved string durations once and retains individual REST settings', async () => {
        const states = new Map();
        states.set(root + 'boostactivetime', { val: '12', ack: true });
        states.set(root + 'windowopenactivetime', { val: 'bad', ack: true });
        const { adapter, change, requests } = await setup(
            { fritz_boosttime: '5', fritz_windowtime: '10' },
            new Map(),
            states,
        );
        assert.deepEqual(states.get(root + 'boostactivetime'), { val: 12, ack: true, q: 0 });
        assert.equal(states.get(root + 'windowopenactivetime').val, 10);
        await change(root + 'windowopenactivetime', 20);
        await adapter.update();
        assert.equal(states.get(root + 'windowopenactivetime').val, 20);
        assert.ok(requests.every(r => r.method === 'GET'));
    });
    it('reports the failing stage in manual updates and clears the error after recovery', async () => {
        const { adapter, logs, f, states, objects, overview, message, replies, unit } = await setup({
            fritz_rest_diagnostics: true,
        });
        assert.equal(objects.get('info.lastError')?.common.write, false);
        assert.ok(logs.some(([level, msg]) => level === 'info' && msg.includes('login successful')));
        assert.ok(
            logs.some(([level, msg]) => level === 'info' && msg.includes('1 devices') && msg.includes('1 units')),
        );
        assert.doesNotMatch(JSON.stringify(logs), /abcdef0123456789|Radiator|0000002|private|instance.invalid/);
        f.mock.mockImplementation(async () => new Response('private response'));
        await message('update');
        assert.equal(replies[0].result, false);
        assert.match(replies[0].error, /overview.*invalid JSON/);
        assert.equal(states.get('info.lastError').val, replies[0].error);
        f.mock.mockImplementation(async url =>
            Response.json(url.pathname.endsWith('/overview') ? overview : { UID: unit.UID }),
        );
        const writer = mock.method(adapter, 'setStateAsync', async (id, state) => {
            if (id === root + 'present') throw new Error('private info');
            states.set(id, state);
        });
        await message('update');
        assert.match(replies[1].error, /ioBroker.*publication/);
        assert.doesNotMatch(replies[1].error, /private/);
        writer.mock.restore();
        await adapter.update();
        assert.equal(states.get('info.lastError').val, '');
        assert.equal(states.get('info.connection').val, true);
    });
    it('reports the box wait at startup and keeps simultaneous rights and update requests local', async () => {
        const { message, replies, states, f, logs } = await setup(
            { fritz_rest_diagnostics: true },
            new Map(),
            new Map(),
            '<BlockTime>120</BlockTime>',
        );
        assert.ok(logs.some(([level, msg]) => level === 'error' && msg.includes('FRITZ!OS BlockTime')));
        assert.equal(states.get('info.connection').val, false);
        assert.equal(states.get('info.failedPolls').val, 1);
        assert.match(states.get('info.lastError').val, /FRITZ!OS BlockTime/);
        await Promise.all([message('rights'), message('update')]);
        assert.equal(replies.length, 2);
        for (const reply of replies) assert.match(reply.error, /blocked.*FRITZ!OS BlockTime/);
        assert.equal(f.mock.calls.length, 1);
        assert.equal(states.get('info.failedPolls').val, 2);
    });
});

describe('REST optional modules and writable schedules', () => {
    afterEach(() => mock.restoreAll());
    const timerId = root + 'timer.';
    const fixture = async (mode = 'compact', options = {}, objects = new Map(), states = new Map()) => {
        const ctx = await setup({ fritz_rest_schedule: mode, ...options }, objects, states);
        const { unit, f, overview, adapter, change } = ctx;
        const t = {
            temperatureOffset: { sensorMode: 'internal', internalOffset: 1 },
            comfortTemperature: { mode: 'temperature', celsius: 22 },
            reducedTemperature: { mode: 'temperature', celsius: 18 },
            adaptiveHeatingModeEnabled: true,
            lockedDeviceLocalEnabled: false,
            lockedDeviceApiEnabled: false,
        };
        const timer = {
            timerMode: 'weekly',
            weekly: [
                { time: 600, temperaturePreset: 'comfort' },
                { time: 780, temperaturePreset: 'reduced' },
                { time: 1020, temperaturePreset: 'comfort' },
                { time: 1440, temperaturePreset: 'reduced' },
            ],
        };
        const writes = [];
        const flags = { deny: false, ignore: false, timeout: false, fail: false };
        f.mock.mockImplementation(async (url, opts) => {
            if (url.pathname.endsWith('/overview'))
                return flags.fail ? new Response('', { status: 500 }) : Response.json(overview);
            if (url.pathname.includes('/overview/units/')) return Response.json(unit);
            assert.ok(url.pathname.endsWith('/configuration/units/x%201'));
            if (flags.deny) return Response.json({ errors: [{ code: 3001 }] }, { status: 400 });
            if (opts.method === 'PUT') {
                const body = JSON.parse(opts.body);
                writes.push(body);
                if (!flags.ignore) {
                    if (body.timer) Object.assign(timer, body.timer);
                    else Object.assign(t, body.interfaces.thermostatInterface);
                }
                if (flags.timeout) throw new Error('dropped');
                return new Response(null, { status: 204 });
            }
            return Response.json({ UID: unit.UID, interfaces: { thermostatInterface: t }, timer });
        });
        await adapter.update();
        return {
            ...ctx,
            timer,
            t,
            flags,
            writes,
            value: dp => states.get(timerId + dp)?.val,
            edit: (dp, ...values) => change(timerId + dp, values.length ? values[0] : true),
        };
    };
    it('keeps new instances compact and shows settings only with REST', async () => {
        for (const [key, val] of Object.entries(native).filter(([k]) => k.startsWith('fritz_rest_'))) {
            assert.equal(items[key].hidden, '!data.fritz_rest');
            assert.equal(items[key].default, val);
        }
        const { objects, states, change, writes } = await fixture('off', { fritz_rest_advanced: false });
        for (const id of [
            'rawUnit',
            'timer.weekly',
            'timer.apply',
            'timer.nextMode',
            'offsetSet',
            'lastInfoTime',
            'lastConnectionTime',
            'offsetSensorMode',
        ]) {
            assert.equal(objects.has(root + id), false, id);
        }
        assert.equal(objects.has('info.failedPolls'), false);
        assert.equal(states.get('info.connection').val, true);
        assert.equal(objects.get(timerId + 'nextChange').common.unit, 's');
        for (const id of ['offset', 'komfort', 'absenk', 'devicelock', 'adaptiveHeatingActive']) {
            assert.equal(objects.get(root + id).common.write, false);
            await change(root + id, 1);
        }
        assert.equal(writes.length, 0);
    });
    it('writes only the requested supported setting and checks locks', async () => {
        const { objects, states, change, writes, t, adapter } = await fixture();
        for (const [dp, input, name, expected] of [
            ['komfort', 21.5, 'comfortTemperature', { mode: 'temperature', celsius: 21.5 }],
            ['absenk', 16, 'reducedTemperature', { mode: 'temperature', celsius: 16 }],
            ['devicelock', true, 'lockedDeviceLocalEnabled', true],
            ['adaptiveHeatingActive', false, 'adaptiveHeatingModeEnabled', false],
        ]) {
            assert.equal(objects.get(root + dp).common.write, true);
            await change(root + dp, input);
            assert.deepEqual(writes.at(-1), { interfaces: { thermostatInterface: { [String(name)]: expected } } });
            assert.equal(states.get(root + dp).val, input);
        }
        await change(root + 'komfort', 21.75);
        t.lockedDeviceApiEnabled = true;
        await change(root + 'absenk', 17);
        await adapter.update();
        assert.equal(objects.get(root + 'absenk').common.write, false);
        assert.equal(writes.length, 4);
    });
    it('keeps compact edits across polling and submits only the verified timer', async () => {
        const { edit, value, objects, adapter, writes, states, timer } = await fixture('compact', {
            fritz_rest_raw: true,
        });
        assert.ok(objects.has(root + 'rawUnit'));
        assert.equal(objects.has(timerId + 'monday.add'), false);
        assert.equal(value('monday.periods'), '10:00-13:00, 17:00-24:00');
        await edit('monday.periods', '10:15-12:45');
        await adapter.update();
        assert.equal(value('monday.periods'), '10:15-12:45');
        assert.equal(value('status'), 'pending');
        assert.equal(writes.length, 0);
        await edit('apply');
        assert.deepEqual(writes, [
            {
                timer: {
                    timerMode: 'weekly',
                    weekly: [
                        { time: 615, temperaturePreset: 'comfort' },
                        { time: 765, temperaturePreset: 'reduced' },
                    ],
                },
            },
        ]);
        assert.equal(value('weekly'), JSON.stringify(timer.weekly));
        assert.equal(value('status'), 'saved');
        assert.deepEqual(states.get(timerId + 'apply'), { val: false, ack: true, q: 0 });
        await edit('enabled', false);
        await edit('apply');
        assert.deepEqual(writes[1], { timer: { timerMode: 'disabled' } });
        await edit('apply');
        assert.equal(writes.length, 2);
    });
    it('adds Blockly slots locally and keeps disabled IDs stable across polling', async () => {
        const { edit, value, adapter, writes, objects, states } = await fixture('periods');
        assert.equal(objects.has(timerId + 'monday.periods'), false);
        assert.equal(objects.has(timerId + 'monday.period3.start'), false);
        await edit('monday.add');
        assert.equal(value('monday.period3.enabled'), false);
        assert.equal(value('monday.add'), false);
        await Promise.all([
            edit('monday.period3.start', '14:00'),
            edit('monday.period3.end', '15:00'),
            edit('monday.period3.enabled'),
            edit('monday.period1.enabled', false),
        ]);
        assert.equal(writes.length, 0);
        await edit('apply');
        await adapter.update();
        assert.deepEqual(
            writes[0].timer.weekly.map(p => p.time),
            [840, 900, 1020, 1440],
        );
        assert.equal(value('monday.period1.enabled'), false);
        assert.equal(value('monday.period2.start'), '17:00');
        assert.equal(value('monday.period3.start'), '14:00');
        await edit('monday.period3.start', '14:05');
        assert.equal(states.get(timerId + 'monday.period3.start').q, 0x41);
        assert.equal(value('monday.period3.start'), '14:00');
        await edit('monday.period3.end', '18:00');
        await edit('apply');
        assert.equal(writes.length, 1);
        await edit('discard');
        assert.equal(value('monday.period3.end'), '15:00');
        assert.equal(value('status'), 'saved');
    });
    it('blocks stale, locked and unauthorized drafts and allows reloading', async () => {
        const { edit, value, timer, adapter, writes, flags, t, objects } = await fixture();
        await edit('tuesday.periods', '11:00-12:00');
        timer.weekly[0].time = 630;
        await edit('apply');
        assert.equal(value('status'), 'conflict');
        await edit('discard');
        assert.equal(value('tuesday.periods'), '');
        assert.equal(value('status'), 'saved');
        assert.equal(value('monday.periods'), '10:30-13:00, 17:00-24:00');
        await edit('monday.periods', '06:00-10:00');
        t.lockedDeviceApiEnabled = true;
        await edit('apply');
        flags.deny = true;
        await adapter.update();
        assert.equal(objects.get(timerId + 'apply').common.write, false);
        assert.equal(value('status'), 'unavailable');
        flags.deny = false;
        t.lockedDeviceApiEnabled = false;
        await adapter.update();
        assert.equal(value('status'), 'pending');
        assert.equal(writes.length, 0);
    });
    it('never retries failed writes or acknowledges an unconfirmed plan', async () => {
        for (const failure of ['ignore', 'timeout']) {
            const { edit, states, value, adapter, writes, flags } = await fixture();
            await edit('monday.periods', '06:00-10:00');
            flags.fail = true;
            await assert.rejects(adapter.update());
            flags.fail = false;
            await adapter.update();
            assert.equal(value('status'), 'pending');
            flags[failure] = true;
            await edit('apply');
            assert.equal(states.get(timerId + 'apply').q, 0x41);
            assert.equal(writes.length, 1);
            await adapter.update();
            assert.notEqual(value('status'), 'saved');
            await edit('discard');
            assert.equal(writes.length, 1);
        }
    });
    it('keeps Blockly slot numbers when two slots once used the same period', async () => {
        const { edit, value, adapter, objects, states } = await fixture('periods');
        await edit('monday.add');
        await edit('monday.period1.enabled', false);
        await edit('monday.period3.start', '10:00');
        await edit('monday.period3.end', '13:00');
        await edit('monday.period3.enabled');
        await edit('apply');
        assert.equal(value('monday.period1.enabled'), false);
        assert.equal(value('monday.period3.enabled'), true);
        await adapter.onUnload(() => {});
        const next = await fixture('periods', {}, objects, states);
        assert.equal(next.value('monday.period1.enabled'), false);
        assert.equal(next.value('monday.period3.enabled'), true);
    });
    it('does not expose sensitive meter or login details in optional unit JSON', async () => {
        const { unit, states, adapter } = await fixture('off', { fritz_rest_raw: true });
        Object.assign(unit.interfaces, { smartmeterInterface: { state: 'valid', smartmeterId: 'private-id' } });
        Object.assign(unit, { pushMail: { recipient: 'private-mail' }, sid: 'private-sid' });
        await adapter.update();
        const json = states.get(root + 'rawUnit').val;
        assert.equal(JSON.parse(json).UID, unit.UID);
        assert.doesNotMatch(json, /private/);
    });
    it('prevents a changed unit identity from inheriting a draft or an apply command', async () => {
        const { edit, adapter, unit, writes, states } = await fixture();
        await edit('monday.periods', '08:00-11:00');
        unit.UID = 'replacement';
        await Promise.all([adapter.update(), edit('apply')]);
        assert.equal(writes.length, 0);
        assert.equal(states.get(timerId + 'apply').q, 0x41);
    });
    it('retires offsetSet and revokes editor writes when disabled without deleting history', async () => {
        const old = { type: 'state', common: { write: true, custom: { history: true } } };
        const objects = new Map([
            [root + 'offsetSet', old],
            [timerId + 'monday.period1.start', structuredClone(old)],
        ]);
        const { change, requests } = await setup({}, objects);
        for (const [id, obj] of objects) {
            if (!id.endsWith('offsetSet') && !id.endsWith('period1.start')) continue;
            assert.equal(obj.common.write, false);
            assert.ok(obj.common.custom.history);
            await change(id, 1);
        }
        assert.ok(requests.every(req => req.method === 'GET'));
    });
});
