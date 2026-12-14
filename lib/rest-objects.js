'use strict';

const { isDeepStrictEqual } = require('node:util');
const { controls } = require('./rest-controls');

const extraControls = new Set([
    'offsetSet',
    'nearestColor',
    'offset',
    'komfort',
    'absenk',
    'adaptiveHeatingActive',
    'devicelock',
]);
const editorControl =
    /^timer\.(enabled|apply|discard|(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\.(add|periods|period[1-5]\.(start|end|enabled)))$/;
const restOnly = dp => extraControls.has(dp) || editorControl.test(dp);
const legacyRoles = {
    komfort: ['value', 'value.temperature', 'level.temperature'],
    absenk: ['value', 'value.temperature', 'level.temperature'],
    offset: ['value', 'value.temperature', 'level.temperature'],
    devicelock: ['indicator', 'switch'],
    adaptiveHeatingActive: ['indicator', 'switch'],
    enabled: ['indicator', 'switch'],
    tsoll: ['value', 'value.temperature', 'level'],
    tist: ['value'],
    lasttarget: ['value.temperature'],
    hkrmode: ['value', 'level'],
    state: ['indicator', 'switch', 'switch.light'],
    level: ['value.level', 'level.dimmer'],
    levelpercentage: ['value.level', 'level', 'level.dimmer'],
    windowopenactiv: ['switch'],
    boostactivetime: ['value'],
    windowopenactivetime: ['value'],
    active: ['button'],
};
const localObjects = async adapter => {
    const prefix = `${adapter.namespace}.`;
    const objects = await adapter.getAdapterObjectsAsync();
    return Object.entries(objects)
        .filter(([id, obj]) => id.startsWith(prefix) && obj?.type === 'state')
        .map(([id, obj]) => ({ id: id.slice(prefix.length), obj }));
};

// AHA uses setObjectNotExists. Restore a suspended shared control before its
// objects are reused. Do not make REST-only commands writable in AHA mode.
const restoreAhaControls = async adapter => {
    for (const { id, obj } of await localObjects(adapter)) {
        const [key, ...parts] = id.split('.');
        const dp = parts.join('.');
        if (!key.startsWith('DECT_') || (!controls.has(dp) && !restOnly(dp))) {
            continue;
        }
        if (restOnly(dp)) {
            const common = { write: false };
            if (['offset', 'komfort', 'absenk'].includes(dp) && (obj.common.write || obj.common.step === 0.5)) {
                Object.assign(common, dp === 'offset' ? { min: -10, max: 10 } : { min: 8, max: 32 });
                if (legacyRoles[dp].includes(obj.common.role)) {
                    Object.assign(common, { role: 'value' });
                }
            } else if (['devicelock', 'adaptiveHeatingActive'].includes(dp) && obj.common.role === 'switch') {
                Object.assign(common, { role: 'indicator' });
            }
            if (Object.entries(common).some(([name, value]) => obj.common[name] !== value)) {
                await adapter.extendObjectAsync(id, { common });
            }
        } else if (obj.native?.restSuspended === true) {
            await adapter.extendObjectAsync(id, { common: { write: true }, native: { restSuspended: false } });
        }
    }
};

const createRegistry = adapter => {
    const known = new Set();
    const enabled = new Set();
    const definitions = new Map();
    const commandIds = new Set();
    const initial = new Map();
    let loading = true;
    const load = async () => {
        for (const { id, obj } of await localObjects(adapter)) {
            initial.set(id, obj);
            const [key, ...parts] = id.split('.');
            const dp = parts.join('.');
            if (!key.startsWith('DECT_')) {
                continue;
            }
            if (dp === 'present') {
                known.add(key);
            }
            if ((controls.has(dp) || restOnly(dp)) && (obj.common.write || obj.native?.restSuspended)) {
                commandIds.add(id);
                if (obj.common.write) {
                    enabled.add(id);
                }
            }
        }
    };
    // Only migrate attributes that are part of the adapter contract. Never
    // replace a whole object, its name, its history settings or custom roles.
    const ensure = async (id, dp, meta, suspended) => {
        const desired = { read: true, write: false, ...meta };
        const signature = JSON.stringify([desired, suspended]);
        if (definitions.get(id) === signature) {
            return;
        }
        const existing = loading ? initial.get(id) : await adapter.getObjectAsync(id);
        if (desired.write || suspended) {
            commandIds.add(id);
        }
        const native = suspended ? { restSuspended: true } : {};
        if (!existing) {
            await adapter.setObjectNotExistsAsync(id, { type: 'state', common: { name: dp, ...desired }, native });
        } else {
            const old = existing.common;
            const common = {};
            for (const [name, value] of Object.entries(desired)) {
                if (name === 'role' && old.role && old.role !== value && !legacyRoles[dp]?.includes(old.role)) {
                    continue;
                }
                if (!isDeepStrictEqual(old[name], value)) {
                    common[name] = value;
                }
            }
            const marker = !!existing.native?.restSuspended !== suspended;
            if (marker || Object.keys(common).length) {
                await adapter.extendObjectAsync(id, {
                    common,
                    ...(marker ? { native: { restSuspended: suspended } } : {}),
                });
            }
        }
        definitions.set(id, signature);
        if (desired.write) {
            enabled.add(id);
        } else {
            enabled.delete(id);
        }
    };
    // An interface, permission, or even a whole device can disappear. Keep
    // the object and its data, but withdraw controls absent from this poll.
    const reconcile = async (next, write) => {
        initial.clear();
        loading = false;
        for (const key of known) {
            if (!next.has(key)) {
                await write(`${key}.present`, false);
            }
        }
        for (const id of enabled) {
            const [key, ...parts] = id.split('.');
            const dp = parts.join('.');
            if (!key.startsWith('DECT_') || next.get(key)?.controls.has(dp)) {
                continue;
            }
            await adapter.extendObjectAsync(id, {
                common: { write: false },
                ...(!restOnly(dp) ? { native: { restSuspended: true } } : {}),
            });
            enabled.delete(id);
            definitions.delete(id);
        }
        known.clear();
        for (const key of next.keys()) {
            if (key.startsWith('DECT_')) {
                known.add(key);
            }
        }
    };
    return { load, ensure, reconcile, known, definitions, commandIds };
};

module.exports = { createRegistry, restoreAhaControls, restOnly };
