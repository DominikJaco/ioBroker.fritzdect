'use strict';

/** Only these messages may be forwarded to the admin UI. */
class RestDeviceError extends Error {}

/**
 * Read an overview list without following redirects or passing on the session ID.
 *
 * @param {string} baseUrl Configured FRITZ!Box URL
 * @param {string | null | undefined} sid Current session ID
 * @param {'devices' | 'units'} resource Overview endpoint
 * @param {typeof fetch} request HTTP transport
 * @returns {Promise<import('./rest-types').OverviewItem[]>} Physical devices or functional units
 */
async function readOverviewList(baseUrl, sid, resource, request) {
    if (typeof sid !== 'string' || !/^[0-9a-f]{16}$/i.test(sid) || sid === '0000000000000000') {
        throw new RestDeviceError('REST: no active FRITZ!Box session');
    }
    const url = new URL(`/api/v0/smarthome/overview/${resource}`, baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new RestDeviceError('REST: invalid FRITZ!Box URL');
    }

    const response = await request(url, {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `AVM-SID ${sid}` },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
        await response.body?.cancel();
        throw new RestDeviceError(`REST: HTTP ${response.status}`);
    }

    const items = await response.json();
    if (!Array.isArray(items) || items.some(item => typeof item?.UID !== 'string' || !item.UID.trim())) {
        throw new RestDeviceError(resource === 'devices' ? 'REST: invalid device list' : 'REST: invalid unit list');
    }
    return items;
}

/**
 * Read physical devices using the adapter's current FRITZ!Box session.
 * Return only diagnostic fields, never push mail settings or the raw response.
 *
 * @param {string} baseUrl Configured FRITZ!Box URL
 * @param {string | null | undefined} sid Session ID from the AHA client
 * @param {typeof fetch} request HTTP transport
 * @returns {Promise<object[]>} Device summaries with the original connection time
 */
async function getRestDevices(baseUrl, sid, request = fetch) {
    const devices = await readOverviewList(baseUrl, sid, 'devices', request);
    return devices.map(({ UID, ain, name, productName, isConnected, lastConnectionTime }) => ({
        UID,
        ain,
        name,
        productName,
        isConnected,
        lastConnectionTime,
    }));
}

/**
 * Read temperature reports for individual units, excluding aggregate group readings.
 *
 * @param {string} baseUrl Configured FRITZ!Box URL
 * @param {string | null | undefined} sid Current session ID
 * @param {typeof fetch} request HTTP transport
 * @returns {Promise<object[]>} Temperatures with the original sensor timestamps
 */
async function getRestTemperatures(baseUrl, sid, request = fetch) {
    const units = await readOverviewList(baseUrl, sid, 'units', request);
    return units
        .filter(unit => !unit.isGroupUnit && unit.interfaces?.temperatureInterface)
        .map(({ UID, deviceUid, isConnected, interfaces }) => {
            const { state, celsius, lastInfoTime } = interfaces?.temperatureInterface ?? {};
            return { UID, deviceUid, isConnected, state, celsius, lastInfoTime };
        });
}

module.exports = { getRestDevices, getRestTemperatures, RestDeviceError };
