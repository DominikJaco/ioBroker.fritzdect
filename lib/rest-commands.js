'use strict';
const { RestError } = require('./rest-client');
const { online, savedTarget, setPointFields } = require('./rest-model');
const { supportsColor } = require('./rest-controls');
const { nearestColor } = require('./rest-palette');
const { readUnit } = require('./rest-unit');

const check = (condition, message = 'invalid command value') => {
    if (!condition) {
        throw new RestError(`REST: ${message}`);
    }
};
const number = (input, min, max, step = 1) => {
    const n = typeof input === 'string' && input.trim() ? Number(input) : input;
    check(Number.isFinite(n) && n >= min && n <= max && Number.isInteger(n / step));
    return n;
};
const bool = input => {
    if ([true, 'true', 1, '1', 'on', 'ON'].includes(input)) {
        return true;
    }
    check([false, 'false', 0, '0', 'off', 'OFF'].includes(input));
    return false;
};
const setOffset = async (api, channel, input) => {
    const internalOffset = number(input, -5, 5, 0.5);
    const getOffset = async () => {
        const { unit: config, path } = await readUnit(api, channel, 'configuration');
        check(!config.interfaces?.thermostatInterface?.lockedDeviceApiEnabled, 'thermostat locked');
        const offset = config.interfaces?.thermostatInterface?.temperatureOffset;
        check(offset?.sensorMode === 'internal' && Number.isFinite(offset.internalOffset), 'manual offset unavailable');
        return { path, value: offset.internalOffset };
    };
    const current = await getOffset();
    if (current.value !== internalOffset) {
        // Never echo the full configuration (timers, sensors, locks, ...).
        const temperatureOffset = { sensorMode: 'internal', internalOffset };
        await api(current.path, 'PUT', {
            interfaces: { thermostatInterface: { temperatureOffset } },
        });
        check((await getOffset()).value === internalOffset, 'offset not confirmed');
    }
    return { offset: internalOffset, offsetSet: internalOffset };
};
const thermostatTarget = async (dp, input, read, t) => {
    let mode;
    let celsius;
    if (dp === 'tsoll') {
        celsius = number(input, 0, 40, 0.5);
        mode = celsius < 8 ? 1 : celsius > 28 ? 2 : 0;
    } else {
        mode = dp === 'hkrmode' ? number(input, 0, 2) : { setmodeauto: 0, setmodeoff: 1, setmodeon: 2 }[dp];
        if (mode === 0) {
            celsius = number(await read('tsoll'), 8, 28, 0.5);
        }
    }
    const range = t.temperatureRangeLock;
    if (range?.isTemperatureLock) {
        check(mode === 0 && celsius >= range.minimum?.celsius && celsius <= range.maximum?.celsius, 'temperature lock');
    }
    return mode === 0 ? { mode: 'temperature', celsius } : { mode: mode === 1 ? 'off' : 'on' };
};

const blindActions = { blindsclose: 'moveDown', blindsopen: 'moveUp', blindsstop: 'stop' };
const targets = ['tsoll', 'hkrmode', 'setmodeauto', 'setmodeon', 'setmodeoff'];
const timers = { boostactive: 'boost', windowopenactiv: 'windowOpenMode' };

// Only fields published as writable in the latest complete snapshot can get here.
// Read the addressed unit again to catch a changed connection, lock or colour.
const command = async (api, channel, dp, input, read) => {
    const { uid, key } = channel;
    if (key.startsWith('template_') && dp === 'toggle') {
        if (bool(input)) {
            await api(`overview/templates/${uid}`, 'POST', { triggerEvent: true });
        }
        return { toggle: false };
    }
    if (key.startsWith('routine_') && dp === 'active') {
        const enabled = bool(input);
        await api(`overview/triggers/${uid}`, 'PUT', { enabled });
        return { active: enabled };
    }
    if (dp === 'boostactivetime' || dp === 'windowopenactivetime') {
        return { [dp]: number(input, 0, 1440) };
    }
    if ((Object.hasOwn(blindActions, dp) || dp.startsWith('setmode')) && !bool(input)) {
        return { [dp]: false };
    }
    check(online(channel), 'unit disconnected');
    const { unit, path } = await readUnit(api, channel, 'overview');
    check(unit.isConnected === true, 'unit disconnected');
    const requireInterface = name => {
        const i = unit.interfaces?.[name];
        check(i?.state === 'valid' && !i.isLockedDeviceApi, 'interface unavailable or locked');
        if (name === 'colorControlInterface') {
            check(supportsColor(i, dp), 'color mode unavailable');
        }
        return i;
    };
    const put = async (name, changes) => {
        requireInterface(name);
        await api(path, 'PUT', { interfaces: { [name]: changes } });
    };
    if (dp === 'offsetSet') {
        requireInterface('thermostatInterface');
        return setOffset(api, channel, input);
    }
    if (targets.includes(dp)) {
        const t = requireInterface('thermostatInterface');
        const target = await thermostatTarget(dp, input, read, t);
        await put('thermostatInterface', { setPointTemperature: target });
        const fields =
            target.mode === 'temperature'
                ? { hkrmode: 0, tsoll: target.celsius, lasttarget: target.celsius, operationmode: 'Auto' }
                : { hkrmode: target.mode === 'off' ? 1 : 2, operationmode: target.mode === 'off' ? 'Off' : 'On' };
        const reported = setPointFields(target);
        Object.assign(fields, {
            setPointMode: reported.setPointMode.val,
            setPointCelsius: reported.setPointCelsius.val,
        });
        if (dp.startsWith('setmode')) {
            fields[dp] = false;
        }
        if (target.mode !== 'temperature') {
            fields.lasttarget = savedTarget(await read('lasttarget'), channel.defaultTarget);
            fields.tsoll = fields.lasttarget;
        }
        return fields;
    }
    if (Object.hasOwn(timers, dp)) {
        const enabled = bool(input);
        const minutes = enabled
            ? number(await read(dp === 'boostactive' ? 'boostactivetime' : 'windowopenactivetime'), 1, 1440)
            : 0;
        const endTime = Math.floor(Date.now() / 1000) + minutes * 60;
        await put('thermostatInterface', { [timers[dp]]: enabled ? { enabled, endTime } : { enabled } });
        const end = dp === 'boostactive' ? 'boostactiveendtime' : 'windowopenactiveendtime';
        const unix = dp === 'boostactive' ? 'boostEndTimeUnix' : 'windowOpenEndTimeUnix';
        return {
            [dp]: enabled,
            [end]: String(new Date(enabled ? endTime * 1000 : 0)),
            [unix]: enabled ? endTime : null,
        };
    }
    if (dp === 'state') {
        const active = bool(input);
        await put('onOffInterface', { active });
        return { state: active };
    }
    if (Object.hasOwn(blindActions, dp)) {
        await put('blindInterface', { blindAction: blindActions[dp] });
        return { [dp]: false };
    }
    if (dp === 'level' || dp === 'levelpercentage') {
        const level = dp === 'level' ? Math.round((number(input, 0, 255) * 100) / 255) : number(input, 0, 100);
        await put('levelControlInterface', { level });
        return { level: Math.round((level * 255) / 100), levelpercentage: level };
    }
    if (dp === 'nearestColor') {
        requireInterface('colorControlInterface');
        const match = nearestColor(input, channel.palette);
        await put('colorControlInterface', { activeHsColorPreset: { presetId: match.presetId } });
        return { nearestColor: JSON.stringify(match) };
    }
    if (dp === 'temperature') {
        const colorTemperature = number(input, 2700, 6500);
        await put('colorControlInterface', { colorTemperature });
        return { temperature: colorTemperature };
    }
    if (['hue', 'saturation', 'unmapped_hue', 'unmapped_saturation'].includes(dp)) {
        const color = requireInterface('colorControlInterface');
        const preset = dp.startsWith('unmapped_') ? null : color.activeHsColorPreset;
        const hue = number(dp.endsWith('hue') ? input : (preset?.hueFromPalette ?? color.hsColor?.hue), 0, 359);
        const saturation = number(
            dp.endsWith('saturation') ? input : (preset?.saturationFromPalette ?? color.hsColor?.saturation),
            0,
            255,
        );
        const match =
            !dp.startsWith('unmapped_') &&
            channel.palette?.find(
                p => Number.isInteger(p.presetId) && p.hueFromPalette === hue && p.saturationFromPalette === saturation,
            );
        await put(
            'colorControlInterface',
            match ? { activeHsColorPreset: { presetId: match.presetId } } : { hsColor: { hue, saturation } },
        );
        return { [dp]: dp.endsWith('hue') ? hue : saturation };
    }
    throw new RestError('REST: unsupported command');
};

module.exports = { command, bool };
