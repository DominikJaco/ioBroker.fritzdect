'use strict';

const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

const createAdapter = proxyquire('../main', {
    '@iobroker/adapter-core': {
        Adapter: class {
            on() {}
        },
    },
});

const setup = async config => {
    const adapter = createAdapter();
    const states = new Map();
    adapter.config = { fritz_user: '', fritz_pw: '', ...config };
    adapter.log = { debug() {}, info() {}, warn() {}, error() {} };
    adapter.getForeignObjectAsync = async () => ({ common: {} });
    adapter.subscribeStates = () => {};
    adapter.setObjectNotExistsAsync = async () => {};
    adapter.extendObject = () => {};
    adapter.extendObjectAsync = async () => {};
    adapter.setStateAsync = async (id, state) => states.set(id, state);
    adapter.getStateAsync = async id => states.get(id) ?? null;

    await adapter.onReady();
    return { adapter, states };
};

describe('Thermostat target values', () => {
    it('writes numeric AHA durations for thermostats and groups with legacy settings', async () => {
        for (const [boost, window, expectedBoost, expectedWindow] of [
            [' 15 ', '30', 15, 30],
            ['0', 1440, 0, 1440],
            ['', 'bad', 5, 5],
            [-1, 1441, 5, 5],
        ]) {
            const { adapter, states } = await setup({ fritz_boosttime: boost, fritz_windowtime: window });
            const ids = ['123', 'grp42'];
            await adapter.createData(
                ids.map(identifier => ({
                    identifier,
                    name: 'Thermostat',
                    functionbitmask: 320,
                    hkr: { boostactive: '0', windowopenactiv: '0' },
                })),
            );
            for (const id of ids) {
                assert.deepEqual(states.get(`DECT_${id}.boostactivetime`), { val: expectedBoost, ack: true });
                assert.deepEqual(states.get(`DECT_${id}.windowopenactivetime`), { val: expectedWindow, ack: true });
            }
        }
    });

    it('uses numeric targets for legacy configuration and existing string states', async () => {
        const { adapter, states } = await setup({ fritz_tsolldefault: '20.5' });
        await adapter.createData([
            { identifier: '123', name: 'Thermostat', functionbitmask: 320, hkr: { tsoll: '253' } },
        ]);
        assert.deepEqual(states.get('DECT_123.tsoll'), { val: 20.5, ack: true });

        for (const mode of ['253', '254']) {
            states.set('DECT_123.tsoll', { val: '21.5', ack: true });
            states.set('DECT_123.lasttarget', { val: '21.5', ack: true });
            await adapter.updateDatapoint('tsoll', mode, '123');
            assert.deepEqual(states.get('DECT_123.tsoll'), { val: 21.5, ack: true });
            assert.deepEqual(states.get('DECT_123.lasttarget'), { val: 21.5, ack: true });
        }
    });
});
