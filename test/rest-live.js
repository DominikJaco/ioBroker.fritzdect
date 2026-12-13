'use strict';

const { createInterface } = require('node:readline/promises');
const { Writable } = require('node:stream');
const { parseArgs } = require('node:util');
const { RestClient, RestHttpError, permissionDenied, safeMessage } = require('../lib/rest-client');
const { channels, fieldsFor, online, configurationFields } = require('../lib/rest-model');
const { readUnit } = require('../lib/rest-unit');
const { Fritz } = require('fritzdect-aha-nodejs');
const { getRestDevices, getRestTemperatures, RestDeviceError } = require('../lib/rest-devices');

// The AHA client skips its POST for an empty username. Keep its challenge handling
// and block time, but submit the empty username supported by password-only devices.
function createClient(origin, username, password) {
    const client = new Fritz(username, password, origin, false);
    if (username) {
        return client;
    }
    client.send_response = async (_url, _username, response) => {
        const result = await fetch(new URL('/login_sid.lua?version=2', origin), {
            method: 'POST',
            body: new URLSearchParams({ username: '', response }),
            redirect: 'error',
            signal: AbortSignal.timeout(10000),
        });
        if (!result.ok) {
            throw new Error('Gateway login request failed');
        }
        const sessionID = (await result.text()).match(/<SID>([0-9a-f]{16})<\/SID>/i)?.[1];
        if (!sessionID || sessionID === '0000000000000000') {
            throw new Error('Gateway login rejected');
        }
        return { sessionID };
    };
    return client;
}

function parseArguments(args) {
    const { positionals, values } = parseArgs({
        args,
        options: {
            temperatures: { type: 'boolean', default: false },
            overview: { type: 'boolean' },
            rights: { type: 'boolean' },
            'offset-test': { type: 'boolean' },
        },
        allowPositionals: true,
    });
    if (positionals.length < 1 || positionals.length > 2) {
        throw new Error('Expected URL and optional username');
    }
    const [url, username = ''] = positionals;
    if (Object.values(values).filter(Boolean).length > 1) throw new Error('Choose a single mode');
    return {
        url,
        username,
        temperatures: values.temperatures,
        ...(values.overview ? { overview: true } : {}),
        ...(values.rights ? { rights: true } : {}),
        ...(values['offset-test'] ? { offsetTest: true } : {}),
    };
}

async function readPassword() {
    if (!process.stdin.isTTY) {
        throw new Error('Interactive terminal required');
    }
    const reader = createInterface({
        input: process.stdin,
        output: new Writable({
            write(_chunk, _encoding, done) {
                done();
            },
        }),
        terminal: true,
        historySize: 0,
    });
    try {
        process.stderr.write('Gerätepasswort (verdeckte Eingabe): ');
        return await reader.question('');
    } finally {
        reader.close();
        process.stderr.write('\n');
    }
}

function temperatureRows(devices, readings, now = Date.now()) {
    const models = new Map(devices.map(device => [device.UID, device.productName]));
    // Consistent row order for repeated checks with the same set of sensors.
    return [...readings]
        .sort((a, b) => a.UID.localeCompare(b.UID))
        .map(reading => {
            const { deviceUid, isConnected, state, celsius, lastInfoTime } = reading;
            return {
                productName: models.get(deviceUid),
                isConnected,
                state,
                celsius,
                lastInfoTime,
                Alter_s:
                    Number.isSafeInteger(lastInfoTime) && lastInfoTime > 0
                        ? Math.floor(now / 1000) - lastInfoTime
                        : undefined,
            };
        });
}

// Exercise the actual adapter session and mapping with GET requests only.
// No device or user identifiers are included in the output.
async function overviewRows(client) {
    const settings = { tsolldefault: 23, exclude_routines: true, exclude_templates: true };
    const overview = await client.api('overview');
    const rows = [];
    const get = path => client.api(path);
    let checkedDetail = false;
    for (const ch of channels(overview, settings).values()) {
        const fields = fieldsFor(ch, settings, undefined);
        let offset;
        const configUID = [];
        const unitUID = [];
        if (online(ch) && !ch.item.isGroupUnit && ch.item.interfaces?.thermostatInterface?.state === 'valid') {
            try {
                const { unit: config } = await readUnit(get, ch, 'configuration', configUID);
                offset = configurationFields(config, true).offsetSet?.val ?? '–';
            } catch (error) {
                offset = permissionDenied(error) ? 'Zugriff verweigert (3001)' : safeMessage(error);
            }
            // Compare the configuration lookup with one control preflight, read-only.
            if (!checkedDetail && ch.uid.includes('%20')) {
                checkedDetail = true;
                try {
                    await readUnit(get, ch, 'overview', unitUID);
                } catch (error) {
                    if (!unitUID.length || !(error instanceof RestHttpError)) {
                        unitUID.push(safeMessage(error));
                    }
                }
            }
        }
        rows.push({
            model: ch.device?.productName ?? ch.item.unitType,
            online: fields.present.val,
            celsius: fields.celsius?.val,
            tsoll: fields.tsoll?.val,
            lastInfoTime: fields.lastInfoTime?.val,
            offset,
            levelpercentage: fields.levelpercentage?.val,
            ...(configUID.length ? { configUID: configUID.join(' → ') } : {}),
            ...(unitUID.length ? { unitUID: unitUID.join(' → ') } : {}),
        });
    }
    return rows;
}

// Only print the three relevant access levels, never the session XML or SID.
const rightsLine = rights => {
    const levels = ['HomeAuto', 'BoxAdmin', 'App'].map(key => {
        const access = rights[key];
        return `${key}=${access === 1 || access === 2 ? access : '–'}`;
    });
    return `Sitzungsrechte – ${levels.join(' | ')}`;
};

async function ask(prompt) {
    const reader = createInterface({ input: process.stdin, output: process.stderr, terminal: true, historySize: 0 });
    try {
        return await reader.question(prompt);
    } finally {
        reader.close();
    }
}

async function run(args) {
    const { url, username, temperatures, overview, rights, offsetTest } = parseArguments(args);
    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
        throw new Error('Invalid URL');
    }
    if (overview || rights || offsetTest) {
        const rest = new RestClient({ Url: target.origin, Username: username, Password: await readPassword() });
        try {
            await rest.login();
            if (rights) {
                console.log(rightsLine(rest.rights));
                return;
            }
            if (offsetTest) {
                const { runOffsetTest } = require('./rest-offset');
                console.log(`Offset-Test an ${target.origin}`);
                await runOffsetTest(rest.api.bind(rest), ask, console.log);
                return;
            }
            const rows = await overviewRows(rest);
            console.log(rightsLine(rest.rights));
            console.log(`REST – ${rows.length} Einheiten, ${rows.filter(row => row.online).length} verbunden`);
            console.table(rows);
        } catch (error) {
            throw new RestDeviceError(safeMessage(error));
        } finally {
            await rest.logout().catch(() => console.error('Abmeldung konnte nicht bestätigt werden.'));
            rest.stop();
        }
        return;
    }
    const client = createClient(target.origin, username, await readPassword());
    // fritzdect-aha-nodejs 2.1.12 logs the session ID even with debugging disabled.
    // Silence its stdout in this standalone process only.
    let devices;
    let readings;
    const log = console.log;
    console.log = () => {};
    try {
        try {
            await client.login_SID();
        } catch {
            throw new RestDeviceError('Anmeldung fehlgeschlagen. Adresse, Anmeldemodus und Kennwort prüfen.');
        }
        devices = await getRestDevices(target.origin, client.sid);
        if (temperatures) {
            readings = temperatureRows(devices, await getRestTemperatures(target.origin, client.sid));
        }
    } finally {
        if (client.sid) {
            const loggedOut = await client.logout_SID().catch(() => false);
            if (!loggedOut) {
                console.error('Abmeldung konnte nicht bestätigt werden.');
            }
        }
        console.log = log;
    }
    console.log(`REST OK – ${devices.length} Geräte`);
    if (readings) {
        console.log(`${readings.length} Temperatursensoren – Alter in Sekunden zum Abrufzeitpunkt`);
        console.table(readings);
        return;
    }
    // Keep names, device identifiers and credentials out of shareable test output.
    console.table(
        devices.map(({ productName, isConnected, lastConnectionTime }) => ({
            productName,
            isConnected,
            lastConnectionTime,
        })),
    );
}

if (require.main === module) {
    run(process.argv.slice(2)).catch(error => {
        if (error instanceof RestDeviceError) {
            console.error(error.message);
        } else {
            console.error('Test fehlgeschlagen. URL, Anmeldung, Zertifikat und Erreichbarkeit prüfen.');
        }
        process.exitCode = 1;
    });
}

module.exports = { temperatureRows, parseArguments, createClient, overviewRows, rightsLine };
