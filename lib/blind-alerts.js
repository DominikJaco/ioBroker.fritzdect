'use strict';

// AHA uses bit 0 for an obstacle and bit 1 for an overheated motor.
// Preserve additional AHA bits without guessing what they mean.
const parseMask = raw => {
    const n = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : raw;
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

const restMask = alerts => {
    if (!Array.isArray(alerts)) {
        return null;
    }
    let mask = 0;
    for (const alert of alerts) {
        if (alert === 'obstacle') {
            mask |= 1;
        } else if (alert === 'temperature') {
            mask |= 2;
        } else if (alert !== 'none') {
            return null;
        }
    }
    return mask;
};

const blindAlerts = mask => {
    const flag = bit => ({ type: 'boolean', role: 'indicator.alarm', val: mask === null ? null : !!(mask & bit) });
    return {
        blindAlertMask: { type: 'number', role: 'value', val: mask },
        blindAlertActive: { type: 'boolean', role: 'indicator.alarm', val: mask === null ? null : mask !== 0 },
        blindObstacle: flag(1),
        blindOverheat: flag(2),
    };
};
const restBlindAlerts = alerts => {
    const fields = blindAlerts(restMask(alerts));
    // Keep positive reports even when the box adds an unfamiliar alarm name.
    if (fields.blindAlertMask.val === null && Array.isArray(alerts)) {
        if (alerts.includes('obstacle')) {
            fields.blindObstacle.val = true;
        }
        if (alerts.includes('temperature')) {
            fields.blindOverheat.val = true;
        }
        if (fields.blindObstacle.val || fields.blindOverheat.val) {
            fields.blindAlertActive.val = true;
        }
    }
    return fields;
};

const publishAhaBlindAlerts = async (adapter, id, raw, create = false) => {
    for (const [dp, { val, ...meta }] of Object.entries(blindAlerts(parseMask(raw)))) {
        const path = `DECT_${id}.${dp}`;
        if (create) {
            await adapter.setObjectNotExistsAsync(path, {
                type: 'state',
                common: { name: dp, read: true, write: false, ...meta },
                native: {},
            });
        }
        const state = { val, ack: true };
        if (adapter.config.fritz_writeonhyst) {
            await adapter.setStateChangedAsync(path, state);
        } else {
            await adapter.setStateAsync(path, state);
        }
    }
};

module.exports = { restBlindAlerts, publishAhaBlindAlerts };
