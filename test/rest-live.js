'use strict';

const { createInterface } = require('node:readline/promises');
const { Writable } = require('node:stream');
const { Fritz } = require('fritzdect-aha-nodejs');
const { getRestDevices, getRestTemperatures, RestDeviceError } = require('../lib/rest-devices');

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
        process.stderr.write('FRITZ!Box-Passwort (verdeckte Eingabe): ');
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

async function run(url, username, temperatures) {
    if (!URL.canParse(url) || !username) {
        throw new Error('Missing URL or username');
    }
    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
        throw new Error('Invalid URL');
    }
    const client = new Fritz(username, await readPassword(), target.origin, false);
    // fritzdect-aha-nodejs 2.1.12 logs the session ID even with debugging disabled.
    // Silence its stdout in this standalone process only.
    let devices;
    let readings;
    const log = console.log;
    console.log = () => {};
    try {
        await client.login_SID();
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
    run(process.argv[2], process.argv[3], process.argv.includes('--temperatures')).catch(error => {
        if (error instanceof RestDeviceError) {
            console.error(error.message);
        } else {
            console.error('Test fehlgeschlagen. URL, Anmeldung, Zertifikat und Erreichbarkeit prüfen.');
        }
        process.exitCode = 1;
    });
}

module.exports = { temperatureRows };
