'use strict';

const assert = require('node:assert/strict');
const { mock } = require('node:test');
const { describe, it, afterEach } = require('mocha');
const proxyquire = require('proxyquire').noCallThru();
const { items } = require('../admin/jsonConfig.json');

const createAdapter = proxyquire('../main', {
    '@iobroker/adapter-core': {
        Adapter: class {
            on() {}
        },
    },
});

function fixture() {
    const adapter = createAdapter();
    adapter.settings.Url = 'https://fritz.box:8443';
    adapter.fritz = adapter.createFritzClient();
    adapter.fritz.sid = '0123456789abcdef';
    adapter.log = { debug() {} };
    const replies = [];
    adapter.sendTo = (...args) => replies.push(args);
    const msg = { from: 'system.adapter.admin.0', command: items._restDevices.command, callback: { id: 1 } };
    return { adapter, replies, msg };
}

describe('REST admin button', () => {
    afterEach(() => mock.restoreAll());

    it('uses the running client, ignores message overrides and replies once', async () => {
        const { adapter, replies, msg } = fixture();
        const devices = [{ UID: '123', lastConnectionTime: 0 }];
        const request = mock.method(globalThis, 'fetch', async () => Response.json(devices));
        await adapter.onMessage({ ...msg, message: { url: 'https://other.invalid', sid: 'ffffffffffffffff' } });
        assert.equal(request.mock.callCount(), 1);
        const [url, options] = request.mock.calls[0].arguments;
        assert.ok(url instanceof URL);
        assert.ok(options);
        assert.equal(url.origin, adapter.settings.Url);
        assert.equal(new Headers(options.headers).get('Authorization'), 'AVM-SID 0123456789abcdef');
        assert.deepEqual(replies, [
            [msg.from, msg.command, { result: JSON.stringify(devices, null, 2) }, msg.callback],
        ]);
    });

    it('makes no request without a callback or without an active client', async () => {
        const { adapter, replies, msg } = fixture();
        const request = mock.method(globalThis, 'fetch', async () => Response.json([]));
        await adapter.onMessage({ ...msg, callback: undefined });
        adapter.fritz = null;
        await adapter.onMessage(msg);
        assert.equal(request.mock.callCount(), 0);
        assert.deepEqual(replies, [
            [msg.from, msg.command, { error: 'REST: no active FRITZ!Box session' }, msg.callback],
        ]);
    });

    it('does not forward exception details, retry login or break the existing AHA command', async () => {
        const { adapter, replies, msg } = fixture();
        const request = mock.method(globalThis, 'fetch', async () => {
            throw new Error('private data from the transport');
        });
        adapter.fritz.getDeviceListInfos = async () => '<devicelist/>';
        await adapter.onMessage(msg);
        await adapter.onMessage({ ...msg, command: 'devices' });
        assert.equal(request.mock.callCount(), 1);
        assert.deepEqual(replies, [
            [msg.from, msg.command, { error: 'REST: failed to read FRITZ!Box devices' }, msg.callback],
            [msg.from, 'devices', { error: '<devicelist/>' }, msg.callback],
        ]);
    });
});
