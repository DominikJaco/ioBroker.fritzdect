'use strict';
const { RestError, RestHttpError, permissionDenied } = require('./rest-client');
const { identifier } = require('./rest-model');

// Alternate spellings are only for classic DECT identifiers with a single
// internal space. Never substitute an AIN for a different UID or lose a suffix.
const unitPaths = (channel, scope) => {
    const { item, id, uid } = channel;
    const choices = [{ format: uid.includes('%20') ? '%20' : 'UID', segment: uid }];
    if (/^\d{5} \d{7}(?:-\d+)?$/.test(item.UID) && identifier(item.UID) === id) {
        choices.push({ format: 'kompakt', segment: id }, { format: '+', segment: uid.replace('%20', '+') });
    }
    const preferred = channel.unitFormats?.[scope];
    if (preferred) {
        choices.sort((a, b) => Number(b.format === preferred) - Number(a.format === preferred));
    }
    return choices;
};

// The response must match the original overview, even if a different URL
// spelling worked. Each endpoint can use a different spelling. Only GET is
// retried, and the caller receives the verified path for a single PUT.
/**
 * @param api Authenticated Smart Home request
 * @param channel Channel from the current overview
 * @param {'overview' | 'configuration'} scope Resource to read
 * @param {string[]} [trace] Diagnostic labels and status codes only
 */
const readUnit = async (api, channel, scope, trace) => {
    const choices = unitPaths(channel, scope);
    for (const [index, { format, segment }] of choices.entries()) {
        const path = `${scope}/units/${segment}`;
        let unit;
        try {
            unit = await api(path);
        } catch (error) {
            if (error instanceof RestHttpError) {
                trace?.push(`${format}:${error.status}${error.code === undefined ? '' : `(${error.code})`}`);
                if (error.status === 400 && !permissionDenied(error) && index + 1 < choices.length) {
                    continue;
                }
            }
            throw error;
        }
        if (unit?.UID !== channel.item.UID || (unit.ain != null && identifier(unit.ain) !== channel.id)) {
            throw new RestError('REST: unexpected unit');
        }
        if (unit.isConnected === false) {
            throw new RestError('REST: unit disconnected');
        }
        channel.unitFormats ??= {};
        channel.unitFormats[scope] = format;
        trace?.push(`${format}:OK`);
        return { unit, path };
    }
    throw new RestError('REST: no valid unit path');
};

module.exports = { readUnit };
