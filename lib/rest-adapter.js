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
const { createRegistry, restOnly } = require('./rest-objects');
const { available, controls } = require('./rest-controls');
const schedule = require('./rest-schedule');
const { command, bool, parameters, configValue } = require('./rest-commands');
const { durationMinutes } = require('./thermostat-duration');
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
const createRestAdapter = (adapter, client = new RestClient(adapter.settings, fetch, adapter.log)) => {
    const settings = { ...adapter.settings, timeZone: adapter.systemConfig?.timeZone };
    const config = adapter.config || {};
    const advanced = config.fritz_rest_advanced !== false;
    const diagnosticsEnabled = config.fritz_rest_diagnostics === true;
    const times = config.fritz_rest_times === true;
    const raw = config.fritz_rest_raw === true;
    const scheduleMode = config.fritz_rest_schedule;
    const editing = ['compact', 'periods'].includes(scheduleMode);
    const api = client.api.bind(client);
    const created = new Set();
    const warnings = new Set();
    const pending = new Map();
    const registry = createRegistry(adapter);
    const confirmed = new Map();
    let lastQueued;
    let failedPolls = 0;
    let firstPoll = true;
    let deniedConfigs = 0;
    let devices = new Map();
    let editors = new Map();
    let stats = {};
    let stopped = false;
    let tail = Promise.resolve();
    let polling;
    const enqueue = (work, target = undefined) => {
        // Only consecutive set points for the same unit can replace each
        // other. A poll or an event such as a template is an ordering barrier.
        const entry = { target, skip: false };
        if (target && lastQueued?.target === target) {
            lastQueued.skip = true;
        }
        lastQueued = entry;
        const job = tail.then(() => {
            if (lastQueued === entry) {
                lastQueued = undefined;
            }
            if (entry.skip) {
                return;
            }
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
    const write = async (id, val, force = false, q = 0) => {
        if (stopped || val === undefined || (!force && pending.has(id))) {
            return;
        }
        const state = { val, ack: true, q };
        if (!force && (settings.fritz_writeonhyst || id.includes('.timer.'))) {
            await adapter.setStateChangedAsync(id, state);
        } else {
            await adapter.setStateAsync(id, state);
        }
        if (!q && (controls.has(id.split('.')[1]) || id.endsWith('.lasttarget') || id.endsWith('.active'))) {
            confirmed.set(id, val);
        }
    };
    const publish = async (key, fields, suspended = new Set(), stale = new Set()) => {
        for (const [dp, field] of Object.entries(fields)) {
            if (stopped) {
                return;
            }
            const id = `${key}.${dp}`;
            const { val, initial, ...meta } = field;
            const exists = registry.definitions.has(id);
            await registry.ensure(id, dp, meta, suspended.has(dp));
            if (stale.has(dp)) {
                const last = await adapter.getStateAsync(id);
                if (last?.ack && last.val != null) {
                    await write(id, last.val, false, 0x40);
                    continue;
                }
            }
            if (initial && exists) {
                continue;
            }
            if (initial && meta.role !== 'button') {
                const stored = await adapter.getStateAsync(id);
                if (stored?.val != null && stored.ack !== false) {
                    if (dp === 'boostactivetime' || dp === 'windowopenactivetime') {
                        const minutes = durationMinutes(stored.val, val);
                        if (minutes !== stored.val) {
                            await write(id, minutes, false, stored.q ?? 0);
                            continue;
                        }
                    }
                    confirmed.set(id, stored.val);
                    continue;
                }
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
                adapter.log.warn(
                    `REST: optional ${configuration ? 'configuration' : 'statistics'} failed. ${safeMessage(error)}`,
                );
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
    const ensureFolder = (id, name) =>
        once(id, () => adapter.setObjectNotExistsAsync(id, { type: 'folder', common: { name }, native: {} }));
    const publishEditor = async channel => {
        const folder = `${channel.key}.timer`;
        const fields = schedule.editorFields(channel.editor);
        for (const [dp, field] of Object.entries(fields)) {
            const parts = dp.split('.');
            let path = folder;
            for (const part of parts.slice(0, -1)) {
                path += `.${part}`;
                await ensureFolder(path, part);
            }
            if (field.write) {
                channel.controls.add(`timer.${dp}`);
            }
        }
        await publish(folder, fields);
        return fields;
    };
    const publishChannel = async (channel, overview) => {
        const { key, id, item, device } = channel;
        const interfaces = item.interfaces || {};
        const role = channelRole(item);
        await once(key, () => adapter.createObject(key.slice(0, -id.length), id, item.name || id, role));
        const previousUid = devices.get(key)?.item.UID ?? (await adapter.getStateAsync(`${key}.restUid`))?.val;
        const replaced = previousUid != null && previousUid !== item.UID;
        if (replaced) {
            for (const path of confirmed.keys()) {
                if (path.startsWith(`${key}.`)) {
                    confirmed.delete(path);
                }
            }
        }
        const previous =
            !replaced && ['on', 'off'].includes(interfaces.thermostatInterface?.setPointTemperature?.mode)
                ? (await adapter.getStateAsync(`${key}.lasttarget`))?.val
                : undefined;
        const fields = fieldsFor(channel, settings, previous);
        if (key.startsWith('DECT_')) {
            registry.known.add(key);
        }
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
        let unitConfig;
        if (validThermostat || (online(channel) && !groupUnit && interfaces.temperatureInterface?.state === 'valid')) {
            const result = await optional(`${key} configuration`, () => readUnit(api, channel, 'configuration'), true);
            unitConfig = result?.unit;
            if (unitConfig && !groupUnit) {
                Object.assign(
                    fields,
                    configurationFields(
                        unitConfig,
                        advanced &&
                            validThermostat &&
                            !unitConfig.interfaces?.thermostatInterface?.lockedDeviceApiEnabled,
                    ),
                );
            }
        }
        const t = unitConfig?.interfaces?.thermostatInterface;
        if (validThermostat && t) {
            for (const dp of Object.keys(parameters)) {
                if (dp === 'offset') {
                    continue;
                }
                const val = configValue(t, dp);
                if (val === undefined) {
                    continue;
                }
                const write = advanced && !t.lockedDeviceApiEnabled;
                fields[dp] =
                    typeof val === 'boolean'
                        ? { val, type: 'boolean', role: write ? 'switch' : 'indicator', write }
                        : {
                              val,
                              type: 'number',
                              role: write ? 'level.temperature' : 'value.temperature',
                              unit: '°C',
                              write,
                              min: 8,
                              max: 28,
                              step: 0.5,
                          };
            }
        }
        if (!advanced) {
            delete fields.offsetSensorMode;
        }
        if (!times) {
            for (const dp of Object.keys(fields)) {
                if (dp.startsWith('lastInfoTime') || dp.endsWith('EndTimeUnix') || dp === 'lastEventTime') {
                    delete fields[dp];
                }
            }
        }
        if (!diagnosticsEnabled) {
            delete fields.lastConnectionTime;
            delete fields.isDeviceSubscribedLocally;
        }
        if (raw && key.startsWith('DECT_')) {
            const json = JSON.stringify(item, (name, value) =>
                /^(smartmeterId|pushMail|sid|token|password|authorization)$/i.test(name) ? undefined : value,
            );
            fields.rawUnit = { type: 'string', role: 'json', val: json };
        }
        const suspended = new Set();
        for (const [dp, field] of Object.entries(fields)) {
            if (field.write && !available(channel, dp)) {
                field.write = false;
                if (!restOnly(dp)) {
                    suspended.add(dp);
                }
            }
        }
        channel.controls = new Set(Object.keys(fields).filter(dp => fields[dp].write));
        if (thermostat) {
            const folder = `${key}.timer`;
            await ensureFolder(folder, 'Thermostat schedule');
            const timer = timerFields(unitConfig?.timer, validThermostat ? thermostat.nextChange : undefined);
            const same = previousUid === item.UID;
            const details = {
                nextChange: timer.nextChange,
                ...(times ? { nextMode: timer.nextMode, nextTemperature: timer.nextTemperature } : {}),
                ...(raw
                    ? { weekly: timer.weekly, mode: timer.mode, ...(!editing ? { enabled: timer.enabled } : {}) }
                    : {}),
            };
            await publish(
                folder,
                details,
                new Set(),
                validThermostat && !unitConfig && same ? new Set(['weekly', 'mode', 'enabled']) : new Set(),
            );
            if (editing) {
                await schedule.refresh(adapter, channel, unitConfig, same, scheduleMode === 'periods');
                if (channel.editor) {
                    await publishEditor(channel);
                }
            }
        }
        await publish(key, fields, suspended);
        if (interfaces.buttonInterface && device?.ain && identifier(device.ain) !== id) {
            const parent = identifier(device.ain);
            if (/^[\w:-]+$/.test(parent)) {
                const child = `DECT_${parent}.button.${id}`;
                await once(child, () => adapter.createObject(`DECT_${parent}.button.`, id, item.name || id, 'button'));
                await publish(child, {
                    name: fields.name,
                    lastpressedtimestamp: fields.lastpressedtimestamp,
                    ...(times ? { lastEventTime: fields.lastEventTime } : {}),
                    buttonState: fields.buttonState,
                });
            }
        }
    };
    const connection = val => adapter.setStateAsync('info.connection', { val, ack: true });
    const sync = async () => {
        const started = Date.now();
        let phase = 'overview request';
        adapter.log.debug('REST: starting poll');
        try {
            const overview = await api('overview');
            phase = 'overview mapping';
            const next = channels(overview, settings);
            phase = 'ioBroker object and state publication';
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
                const last = editors.get(channel.key);
                if (last?.uid === channel.uid) {
                    channel.editor = last.editor;
                }
                await publishChannel(channel, overview);
                if (channel.item.interfaces?.multimeterInterface) {
                    meters.push(channel.id);
                    if (!settings.exclude_stats && online(channel)) {
                        await optional(`${channel.key} statistics`, () => publishStats(channel, allStats));
                    }
                }
            }
            await registry.reconcile(next, write);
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
            editors = new Map(
                [...next]
                    .filter(([, channel]) => channel.editor)
                    .map(([key, { uid, editor }]) => [key, { uid, editor }]),
            );
            devices = next;
            stats = allStats;
            if (diagnosticsEnabled) {
                await write('info.lastSuccessfulPoll', Date.now());
                await write('info.failedPolls', 0);
                await write('info.lastError', '');
            }
            await connection(true);
            const counts = `${overview.devices.length} devices, ${overview.units.length} units, ${next.size} channels in ${Date.now() - started} ms`;
            if (firstPoll || failedPolls) {
                adapter.log.info(`REST: ${failedPolls ? 'polling resumed' : 'initial poll successful'}, ${counts}`);
            } else {
                adapter.log.debug(`REST: poll successful, ${counts}`);
            }
            firstPoll = false;
            failedPolls = 0;
        } catch (error) {
            devices.clear();
            stats = {};
            const failure = error instanceof RestError ? error : new RestError(`REST: ${phase} failed`);
            if (!stopped) {
                failedPolls++;
                adapter.log.debug(
                    `REST: poll ${failedPolls} failed during ${phase} after ${Date.now() - started} ms. ${failure.message}`,
                );
                await connection(false);
                if (diagnosticsEnabled) {
                    await write('info.failedPolls', failedPolls);
                    await write('info.lastError', failure.message);
                }
            }
            throw failure;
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
        if (stopped) {
            return;
        }
        if (failedPolls === 1) {
            adapter.log.error(safeMessage(error));
        } else if (failedPolls % 10 === 0) {
            warn(error);
        }
    };
    const start = async () => {
        const interval = Number(settings.intervall);
        adapter.log.info(
            `REST: starting, ${Number.isFinite(interval) && interval > 0 ? `poll interval ${interval} s` : 'manual updates only'}`,
        );
        await adapter.setObjectNotExistsAsync('info', { type: 'channel', common: { name: 'Information' }, native: {} });
        await adapter.setObjectNotExistsAsync('info.connection', {
            type: 'state',
            common: { name: 'REST connection', type: 'boolean', read: true, write: false, role: 'indicator.connected' },
            native: {},
        });
        if (diagnosticsEnabled) {
            await adapter.setObjectNotExistsAsync('info.lastError', {
                type: 'state',
                common: { name: 'Last REST poll error', type: 'string', role: 'text', read: true, write: false },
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
        }
        await connection(false);
        await registry.load();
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
    // Keep recovery inside the same queue slot as the failed command. Only
    // read actual values. A timeout does not tell us whether the PUT arrived.
    const recover = async (local, token, channel, dp) => {
        if (stopped || pending.get(local) !== token) {
            return;
        }
        let val;
        if (
            ['toggle', 'setmodeauto', 'setmodeon', 'setmodeoff', 'blindsopen', 'blindsclose', 'blindsstop'].includes(dp)
        ) {
            val = false;
        } else if (channel) {
            val = confirmed.get(local) ?? null;
            try {
                if (dp === 'active') {
                    const snapshot = await api('overview');
                    const current = channels(snapshot, settings).get(channel.key);
                    if (current?.uid === channel.uid) {
                        val = current.item.enabled;
                    }
                } else if (dp.startsWith('timer.')) {
                    const fields = await publishEditor(channel);
                    val = fields[dp.slice(6)]?.val ?? null;
                } else if (Object.hasOwn(parameters, dp)) {
                    const { unit } = await readUnit(api, channel, 'configuration');
                    val = configValue(unit.interfaces?.thermostatInterface, dp) ?? null;
                } else if (!['boostactivetime', 'windowopenactivetime', 'nearestColor'].includes(dp)) {
                    const { unit } = await readUnit(api, channel, 'overview');
                    const fresh = fieldsFor(
                        { ...channel, item: unit },
                        settings,
                        confirmed.get(`${channel.key}.lasttarget`),
                    );
                    val = fresh[dp]?.val ?? val;
                }
            } catch {
                // A failed read leaves the last confirmed value (or null) flagged bad.
            }
        }
        if (pending.get(local) === token) {
            await write(local, val ?? null, true, 0x41);
        }
    };
    const change = async (id, state) => {
        const prefix = `${adapter.namespace}.`;
        if (!state || state.ack !== false || stopped || !id.startsWith(prefix)) {
            return;
        }
        const local = id.slice(prefix.length);
        const [key, ...parts] = local.split('.');
        const dp = parts.join('.');
        if (!dp || (parts.length > 1 && parts[0] !== 'timer')) {
            return;
        }
        const destination = devices.get(key);
        const allowed = destination?.controls.has(dp);
        if (!allowed && !registry.commandIds.has(local)) {
            return;
        }
        const token = Symbol();
        pending.set(local, token);
        try {
            await enqueue(
                async () => {
                    const channel = devices.get(key);
                    const sameUnit = channel && channel.uid === destination?.uid;
                    try {
                        if (!allowed) {
                            // Ignore unrelated read-only updates, but settle an actual
                            // unacknowledged command that raced a capability change.
                            if ((await adapter.getStateAsync(local))?.ack === false) {
                                await recover(local, token, null, dp);
                            }
                            return;
                        }
                        if (
                            !sameUnit ||
                            !channel.controls.has(dp) ||
                            (dp.startsWith('timer.') && channel.editor !== destination.editor)
                        ) {
                            throw new RestError('REST: control unavailable');
                        }
                        const read = async name => (await adapter.getStateAsync(`${key}.${name}`))?.val;
                        adapter.log.debug(`REST: processing command ${dp}`);
                        if (dp.startsWith('timer.')) {
                            const name = dp.slice(6);
                            const confirmedTimer = await schedule.scheduleCommand(api, channel, name, state.val);
                            if (confirmedTimer && raw) {
                                const { weekly, mode } = timerFields(confirmedTimer, undefined);
                                await publish(`${key}.timer`, { weekly, mode });
                            }
                            const fields = await publishEditor(channel);
                            if (pending.get(local) === token) {
                                await write(local, fields[name].val, true);
                            }
                            return;
                        }
                        const changed = await command(api, channel, dp, state.val, read);
                        adapter.log.debug(`REST: command ${dp} completed`);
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
                    } catch (error) {
                        warn(error);
                        await recover(local, token, sameUnit ? channel : null, dp);
                    }
                },
                dp === 'tsoll' ? local : undefined,
            );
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
