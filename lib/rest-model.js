'use strict';

const { restBlindAlerts } = require('./blind-alerts');
const { RestError } = require('./rest-client');

// AIN is the existing ioBroker key. Preserve the exact UID (including spaces)
// separately: it is the only identifier used to address REST resources.
const identifier = ain => (typeof ain === 'string' ? ain.replace(/\s/g, '') : '');
const resource = item => {
    if (typeof item?.UID !== 'string' || !item.UID.trim() || /^\.{1,2}$/.test(item.UID)) {
        throw new RestError('REST: missing or invalid UID');
    }
    return encodeURIComponent(item.UID);
};
const channels = (overview, settings) => {
    if (!Array.isArray(overview?.devices) || !Array.isArray(overview.units)) {
        throw new RestError('REST: invalid overview');
    }
    const result = new Map();
    const add = (prefix, item, device = null, group = null) => {
        const id = identifier(item.ain);
        if (!id || /[.*?,;'"`<>\\[\]]/.test(id) || [...id].some(c => c.charCodeAt(0) < 32)) {
            return;
        }
        const key = prefix + id;
        if (result.has(key)) {
            throw new RestError('REST: ambiguous AIN');
        }
        result.set(key, { key, id, item, device, group, uid: resource(item) });
    };
    const devices = new Map(overview.devices.map(d => [d.UID, d]));
    const groups = new Map((overview.groups || []).map(g => [g.unitUid, g]));
    const seen = new Set();
    for (const unit of overview.units) {
        if (seen.has(unit.UID)) {
            throw new RestError('REST: duplicate unit UID');
        }
        seen.add(unit.UID);
        add('DECT_', unit, devices.get(unit.deviceUid), groups.get(unit.UID));
    }
    if (!settings.exclude_templates) {
        for (const item of overview.templates || []) {
            add('template_', item);
        }
    }
    if (!settings.exclude_routines) {
        for (const item of overview.triggers || []) {
            add('routine_', item);
        }
    }
    return result;
};

const online = ({ item, device, group }) =>
    item.isConnected === true && device?.isConnected !== false && group?.isConnected !== false;
const dateString = seconds => (Number.isFinite(seconds) ? String(new Date(seconds * 1000)) : null);
const readableTime = (seconds, timeZone) => {
    const when = timestamp(seconds);
    if (!when) {
        return null;
    }
    const date = new Date(when * 1000);
    if (!Number.isFinite(date.getTime())) {
        return null;
    }
    try {
        return new Intl.DateTimeFormat('de-DE', { timeZone, dateStyle: 'medium', timeStyle: 'short' })
            .format(date)
            .replace(',', '');
    } catch {
        return dateString(when);
    }
};
const modeEnd = mode => (mode ? dateString(mode.enabled ? timestamp(mode.endTime) : 0) : undefined);
const timestamp = seconds => (Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null);
const temperature = target => (target?.mode === 'temperature' ? target.celsius : undefined);
// Preserve the last numeric set point while the valve is forced open or closed.
const savedTarget = (previous, fallback) => {
    for (const raw of [previous, fallback]) {
        const n = typeof raw === 'string' ? Number(raw) : raw;
        if (Number.isFinite(n) && n >= 8 && n <= 28) {
            return n;
        }
    }
    return 23;
};
// A special mode explicitly replaces a previous value. Missing samples (offline) do not.
const presetDegrees = target => (['off', 'on'].includes(target?.mode) ? null : temperature(target));
const errors = ['noError', 'noAdapt', 'valveShort', 'valveMotion', 'valveInstallRun', 'valveInstall', 'valveAdapt'];
const isLight = item =>
    !item.interfaces?.blindInterface &&
    (!!item.interfaces?.colorControlInterface ||
        ['simpleLight', 'dimmableLight', 'colorBulb', 'dimmableColorBulb'].includes(item.unitType));
const channelRole = item => {
    const i = item.interfaces || {};
    if (i.thermostatInterface) {
        return 'thermo.heat';
    }
    if (i.blindInterface) {
        return 'blinds';
    }
    if (isLight(item)) {
        return 'light';
    }
    if (i.onOffInterface || i.multimeterInterface) {
        return 'switch';
    }
    if (i.temperatureInterface) {
        return 'thermo';
    }
    if (i.alertInterface || i.buttonInterface) {
        return 'sensor';
    }
    return 'switch';
};
const modeIds = { hueSaturation: 1, temperature: 4 };
const value = (val, unit = '', extra = {}) => ({
    val,
    type: 'number',
    role: 'value',
    ...(unit ? { unit } : {}),
    ...extra,
});
const info = val => ({ val, type: 'string', role: 'text' });
const flag = val => ({ val, type: 'boolean', role: 'indicator' });
const button = () => ({ ...flag(false), role: 'button', write: true, initial: true });
const toggle = val => ({ ...flag(val), role: 'switch', write: true });
const level = (val, min, max, unit = '', role = 'level') => value(val, unit, { min, max, role, write: true });
const time = seconds => value(timestamp(seconds), 's');
const locks = data => ({ lock: flag(data?.isLockedDeviceApi), devicelock: flag(data?.isLockedDeviceLocal) });

const setPointFields = target => ({
    setPointMode: info(target?.mode ?? null),
    setPointCelsius: value(Number.isFinite(temperature(target)) ? target.celsius : null, '°C'),
});
const specialEnd = mode => time(mode?.enabled ? mode.endTime : null);
const thermostatFields = (t, temp, settings, previous) => {
    const target = t?.setPointTemperature;
    const degrees = temperature(target);
    const mode = { temperature: 0, off: 1, on: 2 }[target?.mode];
    const comfort = temperature(t?.comfortTemperature);
    const night = temperature(t?.reducedTemperature);
    let operation = mode === 1 ? 'Off' : mode === 2 ? 'On' : 'Auto';
    if (degrees !== undefined && degrees === comfort) {
        operation = 'Comfort';
    }
    if (degrees !== undefined && degrees === night) {
        operation = 'Night';
    }
    if (t?.isSummertimeActive) {
        operation = 'Summer';
    }
    if (t?.isHolidayActive) {
        operation = 'Holiday';
    }
    if (t?.boost?.enabled) {
        operation = 'Boost';
    }
    if (t?.windowOpenMode?.enabled) {
        operation = 'WindowOpen';
    }
    const error = errors.indexOf(t?.thermostatState);
    const saved = savedTarget(previous, settings.tsolldefault);
    return {
        ...locks(t),
        ...setPointFields(target),
        comfortMode: info(t?.comfortTemperature?.mode ?? null),
        reducedMode: info(t?.reducedTemperature?.mode ?? null),
        boostEndTimeUnix: specialEnd(t?.boost),
        windowOpenEndTimeUnix: specialEnd(t?.windowOpenMode),
        tist: value(temp?.celsius, '°C', { role: 'value.temperature' }),
        tsoll: level(mode === 1 || mode === 2 ? saved : degrees, 0, 40, '°C', 'level.temperature'),
        hkrmode: { ...level(mode, 0, 2, '', 'level.mode.thermostat'), states: { 0: 'HEAT', 1: 'OFF', 2: 'HEAT' } },
        lasttarget: value(mode === 1 || mode === 2 ? saved : degrees, '°C'),
        operationmode: info(mode === undefined ? undefined : operation),
        operationlist: info('Auto, On, Off, Holiday, Summer, Boost, WindowOpen, Comfort, Night'),
        setmodeauto: button(),
        setmodeoff: button(),
        setmodeon: button(),
        absenk: value(presetDegrees(t?.reducedTemperature), '°C'),
        komfort: value(presetDegrees(t?.comfortTemperature), '°C'),
        boostactive: toggle(t?.boost?.enabled),
        boostactivetime: { ...level(settings.boosttime ?? 5, 0, 1440, 'min'), initial: true },
        boostactiveendtime: info(modeEnd(t?.boost)),
        windowopenactiv: { ...toggle(t?.windowOpenMode?.enabled), role: 'switch.mode.windowopen' },
        windowopenactivetime: { ...level(settings.windowtime ?? 5, 0, 1440, 'min'), initial: true },
        windowopenactiveendtime: info(modeEnd(t?.windowOpenMode)),
        summeractive: flag(t?.isSummertimeActive),
        holidayactive: flag(t?.isHolidayActive),
        errorcode: value(error < 0 ? undefined : error),
        thermostatState: info(t?.thermostatState),
        adaptiveHeatingRunning: flag(t?.isAdaptiveActive),
        endperiod: info(t ? readableTime(t.nextChange?.changeTime, settings.timeZone) : undefined),
        tchange: value(presetDegrees(t?.nextChange?.temperatureChange), '°C'),
    };
};

// An absent value creates the object without refreshing stale measurements.
// A null timestamp explicitly marks "unknown"; never substitute the poll time.
/**
 * @param channel Unit, physical device and matching group
 * @param settings Instance settings
 * @param previous Last numeric target before a valve was opened or closed
 * @returns {Record<string, import("./rest-types").RestField>} States for one channel.
 */
const fieldsFor = (channel, settings, previous) => {
    const { item, device, group, key } = channel;
    const common = { name: info(item.name ?? device?.name), restUid: info(item.UID) };
    if (key.startsWith('template_')) {
        return { ...common, toggle: button() };
    }
    if (key.startsWith('routine_')) {
        return { ...common, active: toggle(item.enabled) };
    }
    const present = online(channel);
    const interfaces = item.interfaces || {};
    const valid = name => (present && interfaces[name]?.state === 'valid' ? interfaces[name] : undefined);
    const fields = {
        ...common,
        present: flag(present),
        unitType: info(item.unitType),
        ...(device
            ? {
                  fwversion: info(device.firmwareVersion),
                  productname: info(device.productName),
                  manufacturer: info(device.manufacturer),
                  lastConnectionTime: time(device.lastConnectionTime),
                  isDeviceSubscribedLocally: flag(device.isDeviceSubscribedLocally),
                  isUpdateAvailable: flag(device.isUpdateAvailable),
                  ...(device.isBatteryPowered || device.batteryValue != null || device.isBatteryLow != null
                      ? {
                            battery: value(present ? device.batteryValue : undefined, '%'),
                            batterylow: flag(present ? device.isBatteryLow : undefined),
                        }
                      : {}),
              }
            : {}),
        ...(group ? { memberUnitUids: info(JSON.stringify(group.memberUnitUids || [])) } : {}),
    };
    const temp = valid('temperatureInterface');
    if (interfaces.temperatureInterface) {
        Object.assign(fields, {
            celsius: value(temp?.celsius, '°C'),
            lastInfoTime: time(temp?.lastInfoTime),
            temperatureState: info(interfaces.temperatureInterface.state),
        });
    }
    if (interfaces.thermostatInterface) {
        Object.assign(fields, thermostatFields(valid('thermostatInterface'), temp, settings, previous));
    }
    if (interfaces.humidityInterface) {
        Object.assign(fields, { rel_humidity: value(valid('humidityInterface')?.relativeHumidity, '%') });
    }
    if (interfaces.illuminanceInterface) {
        Object.assign(fields, { lux: value(valid('illuminanceInterface')?.lux, 'lx') });
    }
    if (interfaces.buttonInterface) {
        Object.assign(fields, {
            lastpressedtimestamp: info(
                present ? dateString(timestamp(valid('buttonInterface')?.lastEventTime)) : undefined,
            ),
            lastEventTime: time(valid('buttonInterface')?.lastEventTime),
            buttonState: info(interfaces.buttonInterface.state),
        });
    }
    if (interfaces.alertInterface) {
        const alert = valid('alertInterface');
        Object.assign(fields, {
            state: flag(alert?.alerts?.some(a => !['none', 'unknown', 'closed'].includes(a))),
            lastalertchgtimestamp: info(alert ? dateString(alert.lastAlertTime) : undefined),
        });
    }
    if (interfaces.onOffInterface) {
        const sw = valid('onOffInterface');
        Object.assign(fields, {
            ...locks(sw),
            state: { ...toggle(sw?.active), role: 'switch.light' },
            switchtype: info(interfaces.multimeterInterface ? 'switch' : 'simpleonoff'),
        });
    }
    if (interfaces.blindInterface) {
        const blind = valid('blindInterface');
        Object.assign(fields, {
            ...restBlindAlerts(valid('alertInterface')?.alerts),
            blindsopen: button(),
            blindsclose: button(),
            blindsstop: button(),
            blindAction: info(blind?.blindAction),
            endpositionsset: flag(blind ? blind.blindState === 'endPositionConfigured' : undefined),
        });
    }
    if (interfaces.levelControlInterface) {
        // REST level is a percentage. AHA exposes a separate 8-bit level.
        const raw = valid('levelControlInterface')?.level;
        Object.assign(fields, {
            level: level(Number.isFinite(raw) ? Math.round((raw * 255) / 100) : undefined, 0, 255),
            levelpercentage: level(raw, 0, 100, '%', isLight(item) ? 'level.dimmer' : 'level'),
        });
    }
    if (interfaces.multimeterInterface) {
        const m = valid('multimeterInterface');
        Object.assign(fields, {
            power: value(m?.power != null ? m.power / 1000 : undefined, 'W'),
            voltage: value(m?.voltage != null ? m.voltage / 1000 : undefined, 'V'),
            energy: value(m?.energy, 'Wh'),
            current: value(m?.current, 'mA'),
            lastInfoTimePower: time(m?.lastInfoTimePower),
            lastInfoTimeVoltage: time(m?.lastInfoTimeVoltage),
            lastInfoTimeCurrent: time(m?.lastInfoTimeCurrent),
            lastInfoTimeEnergy: time(m?.lastInfoTimeEnergy),
            multimeterState: info(interfaces.multimeterInterface.state),
            ...(['avmMeter', 'avmMeterFeedIn'].includes(item.unitType)
                ? {
                      meterDirection: info(item.unitType === 'avmMeter' ? 'supply' : 'feedIn'),
                  }
                : {}),
        });
    }
    if (interfaces.smartmeterInterface) {
        const meter = valid('smartmeterInterface');
        Object.assign(fields, {
            smartmeterInterfaceState: info(interfaces.smartmeterInterface.state),
            smartmeterState: {
                ...info(Array.isArray(meter?.smartmeterState) ? JSON.stringify(meter.smartmeterState) : null),
                role: 'json',
            },
        });
    }
    if (interfaces.colorControlInterface) {
        const color = valid('colorControlInterface');
        const hs = color?.hsColor;
        const preset = color?.activeHsColorPreset;
        const modes = color?.supportedColorModes;
        Object.assign(fields, {
            temperature: level(color?.colorTemperature, 2700, 6500, 'K', 'level.color.temperature'),
            hue: level(preset?.hueFromPalette ?? hs?.hue, 0, 359, '°', 'level.color.hue'),
            saturation: level(preset?.saturationFromPalette ?? hs?.saturation, 0, 255, '', 'level.color.saturation'),
            unmapped_hue: level(hs?.hue, 0, 359, '°'),
            unmapped_saturation: level(hs?.saturation, 0, 255),
            current_mode: value(modeIds[color?.currentColorMode]),
            colorMode: info(color?.currentColorMode ?? null),
            colorPresetId: value(preset?.presetId ?? null),
            supportedColorModes: { ...info(Array.isArray(modes) ? JSON.stringify(modes) : null), role: 'json' },
            supported_modes: value(modes?.reduce((bits, m) => bits | (modeIds[m] || 0), 0)),
            mapped: flag(color ? !!preset : undefined),
            fullcolorsupport: flag(modes?.includes('hueSaturation')),
        });
    }
    return fields;
};

// Use the central unit's reported switch time. Local calculations cannot
// account for holidays, adaptive heating, time zones or manual overrides.
const timerFields = (timer, next) => {
    const mode = typeof timer?.timerMode === 'string' ? timer.timerMode : null;
    const when = timestamp(next?.changeTime);
    const degrees = temperature(next?.temperatureChange);
    return {
        weekly: { ...info(Array.isArray(timer?.weekly) ? JSON.stringify(timer.weekly) : null), role: 'json' },
        mode: info(mode),
        enabled: flag(mode === 'weekly' ? true : mode === 'disabled' ? false : null),
        nextChange: time(when),
        nextMode: info(when ? (next?.temperatureChange?.mode ?? null) : null),
        nextTemperature: value(when && Number.isFinite(degrees) ? degrees : null, '°C'),
    };
};

const configurationFields = (config, allowOffset) => {
    const t = config?.interfaces?.thermostatInterface;
    const offset = t?.temperatureOffset;
    const internal = offset?.sensorMode === 'internal' && Number.isFinite(offset.internalOffset);
    return {
        ...(t
            ? { adaptiveHeatingActive: flag(t.adaptiveHeatingModeEnabled), offsetSensorMode: info(offset?.sensorMode) }
            : {}),
        offset:
            allowOffset && internal
                ? { ...level(offset.internalOffset, -5, 5, '°C', 'level.temperature'), step: 0.5 }
                : value(internal ? offset.internalOffset : config?.interfaces?.temperatureInterface?.offset, '°C'),
    };
};

module.exports = {
    channels,
    resource,
    identifier,
    online,
    fieldsFor,
    configurationFields,
    savedTarget,
    timerFields,
    setPointFields,
    channelRole,
};
