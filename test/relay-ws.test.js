'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { ROUTES } = require('../src/relay-ws');

function tabFixture(id) {
  const hooks = {};
  let socket;
  class Socket {
    constructor(url, protocols) {
      socket = this;
      this.protocol = protocols[0];
      this.readyState = 1;
      queueMicrotask(() => {
        const details = { id, webContentsId: id, url, requestHeaders: {} };
        hooks.before(details, result => { this.headers = result.requestHeaders; });
        hooks.received({ ...details, statusCode: 101, responseHeaders: { 'x-tab': [String(id)] } }, () => {});
        this.onopen();
      });
    }
    send(data) { this.onmessage({ data }); }
    close(code, reason) { this.onclose({ code, reason, wasClean: true }); }
  }
  const page = vm.createContext({ WebSocket: Socket, setTimeout, clearTimeout, atob, btoa });
  page.window = page;
  const session = { cookies: { get: async () => [] }, webRequest: {
    onBeforeSendHeaders: (_, cb) => { hooks.before = cb; },
    onHeadersReceived: (_, cb) => { hooks.received = cb; },
  } };
  const tab = { view: { webContents: { id, session, executeJavaScript: src => vm.runInContext(src, page) } } };
  return { tab, headers: () => socket.headers };
}

test('concurrent tabs keep their handshake and replay unacknowledged frames', async () => {
  const tabs = [tabFixture(1), tabFixture(2)];
  const controller = { tabs: { resolve: id => tabs[id - 1].tab } };
  const call = (action, params) => ROUTES['/relay/ws/' + action](controller, params);
  const opened = await Promise.all([1, 2].map(id => call('open', {
    tab_id: id, url: 'wss://fixture.invalid/example', protocols: ['test'],
    headers: { 'x-owner': String(id) },
  })));
  opened.forEach((reply, i) => {
    assert.equal(reply.headers['x-tab'], String(i + 1));
    assert.equal(tabs[i].headers()['x-owner'], String(i + 1));
    assert.equal(reply.protocol, 'test');
  });
  const ref = { socket_id: opened[0].socket_id };
  await call('send', { ...ref, type: 'text', data: 'ready' });
  await call('send', { ...ref, type: 'binary', data: 'AP8=' });
  const poll = after => call('recv', { ...ref, after, timeout_ms: 2 });
  const first = await poll(0);
  assert.equal(first.frames.length, 2);
  assert.deepEqual((await poll(0)).frames, first.frames);
  const last = await poll(1);
  assert.equal(last.frames[0].t, 'binary');
  assert.equal(last.frames[0].d, 'AP8=');
  assert.equal((await poll(2)).frames.length, 0);
  await call('close', ref);
  assert.equal((await poll(2)).closed.code, 1000);
  await call('close', { socket_id: opened[1].socket_id });
});
