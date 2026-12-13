'use strict';

/** Only these messages may be forwarded to the admin UI. */
class RestDeviceError extends Error {}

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
    if (typeof sid !== 'string' || !/^[0-9a-f]{16}$/i.test(sid) || sid === '0000000000000000') {
        throw new RestDeviceError('REST: no active FRITZ!Box session');
    }
    const url = new URL('/api/v0/smarthome/overview/devices', baseUrl);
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

    const devices = await response.json();
    if (!Array.isArray(devices) || devices.some(device => typeof device?.UID !== 'string' || !device.UID.trim())) {
        throw new RestDeviceError('REST: invalid device list');
    }
    return devices.map(({ UID, ain, name, productName, isConnected, lastConnectionTime }) => ({
        UID,
        ain,
        name,
        productName,
        isConnected,
        lastConnectionTime,
    }));
}

module.exports = { getRestDevices, RestDeviceError };
