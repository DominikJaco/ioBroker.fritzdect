'use strict';

const assert = require('node:assert/strict');
const { describe, it } = require('mocha');
const proxyquire = require('proxyquire').noCallThru();
const { fieldsFor } = require('../lib/rest-model');
const createAdapter = proxyquire('../main', {
    '@iobroker/adapter-core': {
        Adapter: class {
            on() {}
        },
    },
});
const alarmKeys = ['blindAlertMask', 'blindAlertActive', 'blindObstacle', 'blindOverheat'];
const cases = [
    [0, ['none'], [0, false, false, false]],
    [1, ['obstacle'], [1, true, true, false]],
    [2, ['temperature'], [2, true, false, true]],
    [3, ['obstacle', 'temperature'], [3, true, true, true]],
    [null, ['unknown'], [null, null, null, null]],
];

describe('Blind alarms', () => {
    it('decodes AHA at creation and during XML polling, preserving the original boolean', async () => {
        const adapter = createAdapter();
        const states = new Map(),
            objects = new Map();
        Object.assign(adapter, {
            config: { fritz_writeonhyst: true },
            log: { debug() {}, info() {}, warn() {}, error: msg => assert.fail(msg) },
            setObjectNotExistsAsync: async (id, obj) => objects.set(id, obj),
            setStateAsync: async (id, state) => states.set(id, state),
            setStateChangedAsync: async (id, state) => states.set(id, state),
            getStateAsync: async id => states.get(id),
        });
        const key = 'DECT_123.';
        const values = () => alarmKeys.map(dp => states.get(key + dp).val);
        await adapter.createData([
            {
                identifier: '123',
                name: 'Blind',
                functionbitmask: 335888,
                present: '1',
                blind: { mode: 'manuell' },
                alert: { state: '3' },
            },
        ]);
        assert.deepEqual(values(), [3, true, true, true]);
        for (const dp of alarmKeys) {
            assert.equal(objects.get(key + dp).common.write, false);
        }
        for (const [mask, , expected] of cases) {
            const xml =
                '<devicelist><device identifier="123" functionbitmask="335888"><present>1</present><blind><mode>manuell</mode></blind><alert><state>' +
                (mask ?? '') +
                '</state></alert></device></devicelist>';
            await adapter.updateDevices({ getDeviceListInfos: async () => xml });
            assert.deepEqual(values(), expected);
            assert.equal(states.get(key + 'state').val, mask === null ? null : mask === 1);
        }
        await adapter.updateData({ blind: { mode: 'manuell' }, alert: { state: '5' } }, '123');
        assert.deepEqual(values(), [5, true, true, false]);
        await adapter.updateData({ blind: { mode: 'manuell' }, alert: { state: 'bad' } }, '123');
        assert.deepEqual(values(), [null, null, null, null]);
    });
    it('maps REST alarm names to the same bits only on blinds', () => {
        const read = (alerts, blind = true) =>
            fieldsFor(
                {
                    key: 'DECT_123',
                    item: {
                        UID: '123',
                        isConnected: true,
                        interfaces: {
                            ...(blind ? { blindInterface: { state: 'valid' } } : {}),
                            alertInterface: { state: 'valid', alerts },
                        },
                    },
                },
                {},
                null,
            );
        for (const [, names, expected] of cases) {
            const fields = read(names);
            assert.deepEqual(
                alarmKeys.map(dp => fields[dp].val),
                expected,
            );
            assert.ok(alarmKeys.every(dp => !fields[dp].write));
        }
        assert.equal(read(undefined).blindAlertMask.val, null);
        const mixed = read(['temperature', 'unknown']);
        assert.deepEqual(
            alarmKeys.map(dp => mixed[dp].val),
            [null, true, null, true],
        );
        assert.equal(read(['obstacle', 'obstacle']).blindAlertMask.val, 1);
        assert.equal(read(['open'], false).blindAlertMask, undefined);
    });
});
