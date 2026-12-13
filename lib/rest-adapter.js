'use strict';
const { RestClient, RestError, permissionDenied, safeMessage } = require('./rest-client');
const {
    channels,
    identifier,
    online,
    fieldsFor,
    configurationFields,
    timerFields,
    channelRole,
} = require('./rest-model');
const { command, bool } = require('./rest-commands');
const { readUnit } = require('./rest-unit');
const { presets } = require('./rest-palette');
const { statisticsValues } = require('./rest-statistics');

const summary = ({ UID, ain, name, productName, isConnected, lastConnectionTime }) => ({
    UID,
    ain,
    name,
    productName,
    isConnected,
    lastConnectionTime,
});

// All mutable state belongs to this adapter instance, including the request queue.
// A poll cannot complete after a later write and undo its acknowledgement.
const createRestAdapter = (adapter, client = new RestClient(adapter.settings)) => {
    const settings = adapter.settings;
    const api = client.api.bind(client);
    const created = new Set();
    const warnings = new Set();
    const pending = new Map();
    let failedPolls = 0;
    let deniedConfigs = 0;
    let devices = new Map();
    let stats = {};
    let stopped = false;
    let tail = Promise.resolve();
    let polling;
    const enqueue = work => {
        const job = tail.then(() => {
            if (stopped) {
                throw new RestError('REST: stopped');
            }
            return work();
        });
        tail = job.catch(() => {});
        return job;
    };
    const warn = error => {
        if (!stopped) {
            adapter.log.warn(safeMessage(error));
        }
    };
    const once = async (id, fn) => {
        if (created.has(id)) {
            return;
        }
        await fn();
        created.add(id);
    };
    const write = async (id, val, force = false) => {
        if (stopped || val === undefined || (!force && pending.has(id))) {
            return;
        }
        const state = { val, ack: true };
        if (!force && settings.fritz_writeonhyst) {
            await adapter.setStateChangedAsync(id, state);
        } else {
            await adapter.setStateAsync(id, state);
        }
    };
    const publish = async (key, fields) => {
        for (const [dp, field] of Object.entries(fields)) {
            if (stopped) {
                return;
            }
            const id = `${key}.${dp}`;
            const { val, initial, ...meta } = field;
            const exists = created.has(id);
            await once(id, async () => {
                if (meta.role === 'level.dimmer' && (await adapter.getObjectAsync(id))?.common?.role === 'level') {
                    await adapter.extendObjectAsync(id, { common: { role: meta.role } });
                    return;
                }
                await adapter.setObjectNotExistsAsync(id, {
                    type: 'state',
                    common: { name: dp, read: true, write: false, ...meta },
                    native: {},
                });
            });
            if (initial && (exists || (meta.role !== 'button' && (await adapter.getStateAsync(id))?.val != null))) {
                continue;
            }
            await write(id, val);
        }
    };
    const optional = async (key, fn, configuration = false) => {
        try {
            const data = await fn();
            warnings.delete(key);
            return data;
        } catch (error) {
            if (configuration && permissionDenied(error)) {
                deniedConfigs++;
                return;
            }
            if (!warnings.has(key) && !stopped) {
                adapter.log.warn(`${key}: ${safeMessage(error)}`);
            }
            warnings.add(key);
        }
    };
    const publishStats = async (channel, all) => {
        const { id, key } = channel;
        const { unit } = await readUnit(api, channel, 'overview');
        if (unit.isConnected !== true || !unit.statistics) {
            return;
        }
        all[id] = unit.statistics;
        for (const [dp, val] of Object.entries(statisticsValues(unit.statistics))) {
            const kind = dp.split('_')[0];
            await once(`${key}.${kind}_stats`, () => adapter.createStats(id, kind));
            await write(`${key}.${dp}`, val);
        }
    };
    const publishChannel = async (channel, overview) => {
        const { key, id, item, device } = channel;
        const interfaces = item.interfaces || {};
        const role = channelRole(item);
        await once(key, () => adapter.createObject(key.slice(0, -id.length), id, item.name || id, role));
        const previous = ['on', 'off'].includes(interfaces.thermostatInterface?.setPointTemperature?.mode)
            ? (await adapter.getStateAsync(`${key}.lasttarget`))?.val
            : undefined;
        const fields = fieldsFor(channel, settings, previous);
        // AHA "mode" describes manual/automatic operation, not the last movement.
        // Retain the old alias only for channels created by earlier REST previews.
        if (interfaces.blindInterface) {
            if (channel.restModeAlias === undefined) {
                const existing = await adapter.getObjectAsync(`${key}.mode`);
                channel.restModeAlias = existing?.common?.role === 'text' && existing.common.name === 'mode';
            }
            if (channel.restModeAlias) {
                fields.mode = fields.blindAction;
            }
        }
        // Only the first sample after a switch command can be suppressed.
        // Never delay an external change after confirmation or a normal long polling interval.
        const guard = channel.switchGuard;
        if (
            guard &&
            Date.now() < guard.until &&
            typeof fields.state?.val === 'boolean' &&
            fields.state.val !== guard.active
        ) {
            fields.state.val = undefined;
        }
        delete channel.switchGuard;
        channel.defaultTarget = settings.tsolldefault;
        channel.palette = overview.globals?.avmPresets?.hsColorPalette;
        const color = interfaces.colorControlInterface;
        if (color) {
            const palette = presets(channel.palette);
            fields.colorPalette = { type: 'string', role: 'json', val: JSON.stringify(palette) };
            if (palette.length && color.state === 'valid' && color.supportedColorModes?.includes('hueSaturation')) {
                fields.nearestColor = { type: 'string', role: 'json', write: true, val: undefined };
            }
        }
        const thermostat = interfaces.thermostatInterface;
        const validThermostat = online(channel) && thermostat?.state === 'valid';
        const groupUnit = item.isGroupUnit || channel.group || item.unitType === 'thermostatGroup';
        let timer;
        if (validThermostat || (online(channel) && !groupUnit && interfaces.temperatureInterface?.state === 'valid')) {
            const config = await optional(`${key} configuration`, () => readUnit(api, channel, 'configuration'), true);
            if (validThermostat) {
                timer = config?.unit.timer;
            }
            if (validThermostat && groupUnit && config?.unit.interfaces?.thermostatInterface) {
                const { adaptiveHeatingActive } = configurationFields(config.unit, false);
                if (adaptiveHeatingActive) {
                    fields.adaptiveHeatingActive = adaptiveHeatingActive;
                }
            }
            if (config && !groupUnit) {
                Object.assign(fields, configurationFields(config.unit, validThermostat));
            }
        }
        if (thermostat) {
            const folder = `${key}.timer`;
            await once(folder, () =>
                adapter.setObjectNotExistsAsync(folder, {
                    type: 'folder',
                    common: { name: 'Thermostat schedule' },
                    native: {},
                }),
            );
            await publish(folder, timerFields(timer, validThermostat ? thermostat.nextChange : undefined));
        }
        channel.controls = new Set(Object.keys(fields).filter(dp => fields[dp].write));
        await publish(key, fields);
        if (interfaces.buttonInterface && device?.ain && identifier(device.ain) !== id) {
            const parent = identifier(device.ain);
            if (/^[\w:-]+$/.test(parent)) {
                const child = `DECT_${parent}.button.${id}`;
                await once(child, () => adapter.createObject(`DECT_${parent}.button.`, id, item.name || id, 'button'));
                await publish(child, {
                    name: fields.name,
                    lastpressedtimestamp: fields.lastpressedtimestamp,
                    lastEventTime: fields.lastEventTime,
                    buttonState: fields.buttonState,
                });
            }
        }
    };
    const connection = val => adapter.setStateAsync('info.connection', { val, ack: true });
    const sync = async () => {
        try {
            const overview = await api('overview');
            const next = channels(overview, settings);
            deniedConfigs = 0;
            const meters = [];
            const allStats = {};
            for (const channel of next.values()) {
                if (stopped) {
                    return;
                }
                const previous = devices.get(channel.key);
                if (previous?.uid === channel.uid) {
                    channel.unitFormats = previous.unitFormats;
                    channel.switchGuard = previous.switchGuard;
                    channel.restModeAlias = previous.restModeAlias;
                }
                await publishChannel(channel, overview);
                if (channel.item.interfaces?.multimeterInterface) {
                    meters.push(channel.id);
                    if (!settings.exclude_stats && online(channel)) {
                        await optional(`${channel.key} statistics`, () => publishStats(channel, allStats));
                    }
                }
            }
            for (const key of devices.keys()) {
                if (key.startsWith('DECT_') && !next.has(key)) {
                    await write(`${key}.present`, false);
                }
            }
            await write('global.statdevices', JSON.stringify(meters));
            if (stopped) {
                return;
            }
            // A denial for one unit must not hide permitted units or break polling.
            if (deniedConfigs === 0) {
                warnings.delete('configuration:3001');
            } else if (!warnings.has('configuration:3001')) {
                warnings.add('configuration:3001');
                adapter.log.warn(
                    `REST: configuration access denied (3001) for ${deniedConfigs} unit(s). Check session rights. Overview polling continues.`,
                );
            }
            devices = next;
            stats = allStats;
            await write('info.lastSuccessfulPoll', Date.now());
            await write('info.failedPolls', 0);
            await connection(true);
            if (failedPolls) {
                adapter.log.info('REST polling resumed.');
                failedPolls = 0;
            }
        } catch (error) {
            devices.clear();
            stats = {};
            if (!stopped) {
                failedPolls++;
                await connection(false);
                await write('info.failedPolls', failedPolls);
            }
            throw error;
        }
    };
    const update = () => {
        if (!polling) {
            polling = enqueue(sync).finally(() => {
                polling = undefined;
            });
        }
        return polling;
    };
    const pollWarning = error => {
        if (failedPolls === 1 || failedPolls % 10 === 0) {
            warn(error);
        }
    };
    const start = async () => {
        await adapter.setObjectNotExistsAsync('info', { type: 'channel', common: { name: 'Information' }, native: {} });
        await adapter.setObjectNotExistsAsync('info.connection', {
            type: 'state',
            common: { name: 'REST connection', type: 'boolean', read: true, write: false, role: 'indicator.connected' },
            native: {},
        });
        await adapter.setObjectNotExistsAsync('info.lastSuccessfulPoll', {
            type: 'state',
            common: {
                name: 'Last successful REST poll',
                type: 'number',
                read: true,
                write: false,
                role: 'value.time',
                unit: 'ms',
            },
            native: {},
        });
        await adapter.setObjectNotExistsAsync('info.failedPolls', {
            type: 'state',
            common: {
                name: 'Consecutive failed REST polls',
                type: 'number',
                read: true,
                write: false,
                role: 'value',
                min: 0,
            },
            native: {},
        });
        await connection(false);
        await adapter.createGlobal();
        if (!settings.exclude_templates) {
            await adapter.createTemplateResponse();
        }
        await update().catch(pollWarning);
        if (stopped) {
            return;
        }
        adapter.subscribeStates('*');
        if (settings.intervall > 0) {
            adapter.polling = adapter.setInterval(() => {
                if (!polling) {
                    update().catch(pollWarning);
                }
            }, settings.intervall * 1000);
        }
    };
    const change = async (id, state) => {
        const prefix = `${adapter.namespace}.`;
        if (!state || state.ack !== false || stopped || !id.startsWith(prefix)) {
            return;
        }
        const local = id.slice(prefix.length);
        const [key, dp, ...other] = local.split('.');
        const destination = devices.get(key);
        if (!dp || other.length || !destination?.controls.has(dp)) {
            return;
        }
        const token = Symbol();
        pending.set(local, token);
        try {
            await enqueue(async () => {
                const channel = devices.get(key);
                if (!channel?.controls.has(dp) || channel.uid !== destination.uid) {
                    throw new RestError('REST: control unavailable');
                }
                const read = async name => (await adapter.getStateAsync(`${key}.${name}`))?.val;
                const changed = await command(api, channel, dp, state.val, read);
                if (dp === 'state') {
                    channel.switchGuard = { active: changed.state, until: Date.now() + 5000 };
                }
                if (dp === 'toggle' && bool(state.val)) {
                    await write('template.lasttemplate', channel.id, true);
                }
                for (const [name, val] of Object.entries(changed)) {
                    const target = `${key}.${name}`;
                    if (!pending.has(target) || pending.get(target) === token) {
                        await write(target, val, true);
                    }
                }
            });
        } catch (error) {
            warn(error);
        } finally {
            if (pending.get(local) === token) {
                pending.delete(local);
            }
        }
    };
    const diagnostics = async name => {
        if (name === 'statistic') {
            return stats;
        }
        if (name === 'rights') {
            if (!client.sid) {
                await client.login();
            }
            return client.rights;
        }
        if (name === 'restDevices') {
            return (await api('overview/devices')).map(summary);
        }
        const overview = await api('overview');
        switch (name) {
            case 'devices':
                return overview.devices.map(summary);
            case 'groups':
                return overview.groups || [];
            case 'templates':
                return (overview.templates || []).map(summary);
            case 'trigger':
                return (overview.triggers || []).map(({ UID, ain, name, enabled }) => ({ UID, ain, name, enabled }));
            case 'color':
                return overview.globals?.avmPresets || {};
            default:
                throw new RestError('REST: unsupported message');
        }
    };
    const message = async obj => {
        if (!obj || (!obj.callback && obj.command !== 'update')) {
            return;
        }
        let reply;
        try {
            if (obj.command === 'test') {
                reply = 'Message received (sendTo works). This is not an indication that FB is reachable!';
            } else if (obj.command === 'update') {
                await update();
                reply = { result: true };
            } else {
                reply = { result: JSON.stringify(await enqueue(() => diagnostics(obj.command)), null, 2) };
            }
        } catch (error) {
            reply = { result: false, error: safeMessage(error) };
            warn(error);
        }
        if (obj.callback && !stopped) {
            adapter.sendTo(obj.from, obj.command, reply, obj.callback);
        }
    };
    const stop = async () => {
        stopped = true;
        client.stop();
        await connection(false);
    };
    return { start, stop, change, message, update };
};
module.exports = { createRestAdapter };
