'use strict';
const { isDeepStrictEqual } = require('node:util');
const { setTimeout: wait } = require('node:timers/promises');
const { RestError, safeMessage } = require('../lib/rest-client');
const { channels, online } = require('../lib/rest-model');
const { readUnit } = require('../lib/rest-unit');
const { command } = require('../lib/rest-commands');

const ensure = (ok, message) => {
    if (!ok) throw new RestError(message);
};

const eligible = unit => {
    const t = unit.interfaces?.thermostatInterface;
    return (
        !unit.groupUid &&
        !unit.isGroupUnit &&
        unit.unitType !== 'thermostatGroup' &&
        t?.state === 'valid' &&
        !t.isLockedDeviceApi
    );
};
const candidates = async api => {
    const overview = await api('overview');
    const members = new Set((overview.groups ?? []).flatMap(group => group.memberUnitUids ?? []));
    const all = channels(overview, { exclude_templates: true, exclude_routines: true });
    return [...all.values()].filter(ch => online(ch) && !ch.group && !members.has(ch.item.UID) && eligible(ch.item));
};
const label = ch => {
    // Display local names only in the interactive picker. Strip terminal escapes.
    const name = String(ch.item.name || ch.device?.productName || 'Thermostat')
        .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
        .slice(0, 80);
    return `${name} (…${ch.id.slice(-4)})`;
};
const offsetOf = config => {
    const t = config.interfaces?.thermostatInterface;
    const value = t?.temperatureOffset?.internalOffset;
    ensure(!config.groupUid && !config.isGroupUnit && !t?.lockedDeviceApiEnabled, 'Gruppe oder API-Sperre erkannt.');
    ensure(
        t?.temperatureOffset?.sensorMode === 'internal' &&
            Number.isInteger(value * 2) &&
            Number.isFinite(value) &&
            Math.abs(value) <= 5,
        'Kein gültiger interner Offset verfügbar.',
    );
    return value;
};
const schedule = config => ({ mode: config.timer?.timerMode, weekly: config.timer?.weekly });

// This extra guard is exclusive to the interactive test. Pass the original
// adapter command a restricted transport so even an ambiguous PUT failure
// leads to a readback, and a concurrent edit is never deliberately overwritten.
const change = async (api, ch, from, to, beforeWrite, observe) => {
    let lastConfig;
    let sent = false;
    const guarded = async (path, method = 'GET', body) => {
        if (method === 'GET') {
            const data = await api(path);
            if (path.startsWith('configuration/units/')) {
                lastConfig = { path, data };
                if (sent) observe(data);
            } else ensure(eligible(data), 'Thermostat ist gesperrt oder Teil einer Gruppe.');
            return data;
        }
        const expected = {
            interfaces: { thermostatInterface: { temperatureOffset: { sensorMode: 'internal', internalOffset: to } } },
        };
        ensure(
            !sent && method === 'PUT' && path === lastConfig?.path && isDeepStrictEqual(body, expected),
            'Unerwarteter Schreibversuch blockiert.',
        );
        ensure(offsetOf(lastConfig.data) === from, 'Offset wurde zwischenzeitlich geändert.');
        beforeWrite(lastConfig.data);
        sent = true;
        return api(path, method, body);
    };
    await command(guarded, ch, 'offsetSet', to, async () => undefined);
    ensure(sent, 'Offset wurde bereits anderweitig geändert.');
};

// Closing a terminal or pressing Ctrl+C must not stop an in-flight recovery.
// A hard kill or loss of network can still prevent verification.
const runOffsetTest = async (api, ask, report, pause = ms => wait(ms)) => {
    const devices = await candidates(api);
    ensure(devices.length, 'Kein erreichbares, ungruppiertes Thermostat gefunden.');
    devices.forEach((ch, i) => report(`${i + 1}. ${label(ch)}`));
    const answer = (await ask('Thermostat wählen (Nummer, Enter bricht ab) ')).trim();
    if (!answer) return report('Abgebrochen. Keine Änderung.');
    const ch = devices[Number(answer) - 1];
    ensure(/^[1-9]\d*$/.test(answer) && ch, 'Ungültige Auswahl. Keine Änderung.');
    const read = async () => (await readUnit(api, ch, 'configuration')).unit;
    const initial = await read();
    const original = offsetOf(initial);
    const plan = structuredClone(schedule(initial));
    ensure(Array.isArray(plan.weekly), 'Wochenplan nicht lesbar (timer.weekly fehlt). Keine Änderung.');
    const trial = original > 0 ? original - 0.5 : original + 0.5;
    report(`${label(ch)} · Offset in °C  ${original} → ${trial} → ${original}`);
    report('Nur den Offset kurz ändern und zurücksetzen. Bei Verbindungsabbruch den Ausgangswert manuell prüfen.');
    if ((await ask('Zum Start exakt TEST eingeben, sonst Abbruch ')).trim() !== 'TEST') {
        return report('Abgebrochen. Keine Änderung.');
    }

    let attempted = false;
    let interrupted = false;
    let changedPlan = false;
    let failure;
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const interrupt = () => {
        interrupted = true;
    };
    const unchanged = config => isDeepStrictEqual(schedule(config), plan);
    const observe = config => {
        changedPlan ||= !unchanged(config);
    };
    const restore = async () => {
        // Even if the connection failed after dispatch, the box may
        // have applied the value. Only repeat reads, never a PUT.
        try {
            let snapshot;
            for (const delay of [0, 500, 1500]) {
                if (delay) await pause(delay);
                try {
                    snapshot = await read();
                    if (offsetOf(snapshot) !== original || !failure || delay === 1500) break;
                } catch (error) {
                    if (delay === 1500) throw error;
                }
            }
            const actual = offsetOf(snapshot);
            observe(snapshot);
            ensure(actual === original || actual === trial, 'Fremder Offset erkannt. Keine weitere Änderung.');
            if (actual === trial) {
                try {
                    await change(api, ch, trial, original, observe, observe);
                } catch (error) {
                    // A lost reply is not a reason to repeat the write.
                    failure ??= error;
                }
            }
            const final = await read();
            ensure(offsetOf(final) === original, 'Rücksetzung nicht bestätigt.');
            observe(final);
        } catch (error) {
            throw new RestError(
                `ACHTUNG – ${safeMessage(error)} Offset manuell prüfen (Ausgangswert ${original} °C) und Wochenplan kontrollieren.`,
            );
        }
    };
    for (const sig of signals) process.on(sig, interrupt);
    try {
        const current = (await candidates(api)).find(device => device.key === ch.key);
        ensure(current?.uid === ch.uid, 'Gerät oder Gruppenzuordnung hat sich geändert. Keine Änderung.');
        try {
            await change(
                api,
                ch,
                original,
                trial,
                config => {
                    ensure(!interrupted && unchanged(config), 'Abbruch oder geänderter Wochenplan. Keine Änderung.');
                    attempted = true;
                },
                observe,
            );
            report(`Testwert ${trial} °C von der Zentrale bestätigt.`);
        } catch (error) {
            if (!attempted) throw error;
            failure = error;
        } finally {
            if (attempted) {
                await restore();
            }
        }
        report(`Ausgangswert ${original} °C bestätigt.`);
        ensure(!changedPlan, 'ACHTUNG – Wochenplan abweichend oder nicht mehr lesbar. Bitte manuell prüfen.');
        report('Wochenplan bei den Kontrollabfragen unverändert.');
        if (failure) throw new RestError(`Schreibtest nicht eindeutig bestätigt – ${safeMessage(failure)}`);
        if (interrupted) report('Abbruchsignal empfangen. Kontrolle abgeschlossen.');
    } finally {
        for (const sig of signals) process.off(sig, interrupt);
    }
};
module.exports = { runOffsetTest };
