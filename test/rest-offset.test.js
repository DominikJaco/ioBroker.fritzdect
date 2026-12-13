'use strict';
const assert = require('node:assert/strict');
const { describe, it } = require('mocha');
const { runOffsetTest } = require('./rest-offset');
const { parseArguments } = require('./rest-live');

const change = internalOffset => ({
    interfaces: { thermostatInterface: { temperatureOffset: { sensorMode: 'internal', internalOffset } } },
});

function setup(initial = 0) {
    const unit = {
        UID: '01234 0000001',
        ain: '01234 0000001',
        name: 'Room',
        isConnected: true,
        unitType: 'avmThermostat',
        ...change(initial),
        timer: { timerMode: 'weekly', weekly: [{ temperaturePreset: 'comfort', time: 425 }] },
    };
    const t = Object.assign(unit.interfaces.thermostatInterface, { state: 'valid', isLockedDeviceApi: false });
    const state = {
        unit,
        t,
        groups: [],
        answers: ['1', 'TEST'],
        messages: /** @type {string[]} */ ([]),
        writes: /** @type {object[]} */ ([]),
        afterWrite() {},
        confirm() {},
    };
    const api = async (path, method = 'GET', body) => {
        if (method === 'GET' && path === 'overview') {
            return structuredClone({ devices: [], units: [unit], groups: state.groups });
        }
        if (method === 'GET' && path === 'overview/units/01234%200000001') return structuredClone(unit);
        assert.equal(path, 'configuration/units/01234%200000001');
        if (method === 'GET') return structuredClone(unit);
        assert.equal(method, 'PUT');
        state.writes.push(structuredClone(body));
        t.temperatureOffset = structuredClone(body.interfaces.thermostatInterface.temperatureOffset);
        state.afterWrite();
    };
    const run = () =>
        runOffsetTest(
            api,
            async () => {
                if (state.answers.length === 1) state.confirm();
                return state.answers.shift();
            },
            message => state.messages.push(message),
            async () => {},
        );
    return Object.assign(state, { run });
}

describe('Interactive offset check', () => {
    it('requires a separate mode', () => {
        const args = ['http://example.invalid', '--offset-test'];
        assert.equal(parseArguments(args).offsetTest, true);
        for (const other of ['--overview', '--rights', '--temperatures']) {
            assert.throws(() => parseArguments([...args, other]));
        }
    });
    for (const [original, trial] of [
        [0, 0.5],
        [-5, -4.5],
        [5, 4.5],
    ]) {
        it(`only writes the offset and restores ${original} °C`, async () => {
            const s = setup(original);
            await s.run();
            assert.deepEqual(s.writes, [change(trial), change(original)]);
            assert.equal(s.t.temperatureOffset.internalOffset, original);
            assert.match(s.messages.at(-1) ?? '', /unverändert/);
        });
    }
    it('does not write on cancellation or lowercase confirmation', async () => {
        for (const answers of [[''], ['1', 'test'], ['1', '']]) {
            const s = setup();
            s.answers = answers;
            await s.run();
            assert.deepEqual(s.writes, []);
        }
    });
    it('rejects groups, locked or offline units, external sensors and missing schedules', async () => {
        for (const modify of [
            s => s.groups.push({ memberUnitUids: [s.unit.UID] }),
            s => (s.unit.groupUid = 'group'),
            s => (s.unit.isGroupUnit = true),
            s => (s.unit.isConnected = false),
            s => (s.t.isLockedDeviceApi = true),
            s => (s.t.temperatureOffset.sensorMode = 'external'),
            s => delete s.unit.timer,
        ]) {
            const s = setup();
            modify(s);
            await assert.rejects(s.run());
            assert.deepEqual(s.writes, []);
        }
    });
    it('rechecks group membership, weekly schedule and offset after the prompt', async () => {
        for (const modify of [
            s => s.groups.push({ memberUnitUids: [s.unit.UID] }),
            s => (s.unit.timer.weekly = []),
            s => (s.t.temperatureOffset.internalOffset = -2),
        ]) {
            const s = setup();
            s.confirm = () => modify(s);
            await assert.rejects(s.run());
            assert.deepEqual(s.writes, []);
        }
    });
    it('recovers after a lost PUT response without replaying either write', async () => {
        for (const lost of [1, 2]) {
            const s = setup();
            s.afterWrite = () => {
                if (s.writes.length === lost) throw new Error('timeout');
            };
            await assert.rejects(s.run(), /nicht eindeutig/);
            assert.deepEqual(s.writes, [change(0.5), change(0)]);
            assert.equal(s.t.temperatureOffset.internalOffset, 0);
        }
    });
    it('reports a changed weekly schedule and only restores the offset', async () => {
        const s = setup();
        s.afterWrite = () => {
            s.unit.timer.weekly = [];
        };
        await assert.rejects(s.run(), /Wochenplan abweichend/);
        assert.deepEqual(s.writes, [change(0.5), change(0)]);
        assert.deepEqual(s.unit.timer.weekly, []);
    });
    it('does not overwrite a concurrent offset edit', async () => {
        const s = setup();
        s.afterWrite = () => {
            s.t.temperatureOffset.internalOffset = 2;
        };
        await assert.rejects(s.run(), /Fremder Offset/);
        assert.deepEqual(s.writes, [change(0.5)]);
        assert.equal(s.t.temperatureOffset.internalOffset, 2);
    });
    it('requests a manual check if the restore is not applied', async () => {
        const s = setup();
        s.afterWrite = () => {
            s.t.temperatureOffset.internalOffset = 0.5;
        };
        await assert.rejects(s.run(), /manuell prüfen.*Ausgangswert 0/);
        assert.deepEqual(s.writes, [change(0.5), change(0)]);
    });
});
