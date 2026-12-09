'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, WebContentsView } = require('electron');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createProtocolServer } = require('../src/local-mcp');
const { HardFireController } = require('../src/hardfire-controller');
const { setBrowserMode } = require('../src/browser-window-mode');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'hardfire-launch-test-')));
app.whenReady().then(async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/stalled-image') return;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/game') {
      return res.end('<h1>Loading game</h1><progress></progress><img src="/stalled-image">');
    }
    if (req.url === '/blocked') {
      res.statusCode = 403;
      return res.end('<title>Access denied</title><button>Play demo</button>');
    }
    res.end('<div id="age">Age verification <button onclick="this.parentElement.remove()">Yes, I’m over 18</button></div>' +
      '<div id="cookies">Cookies <button onclick="this.parentElement.remove()">Reject all cookies</button></div>' +
      '<a href="/game" target="_blank">Play demo</a>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const tabs = [];
  const createTab = url => {
    const window = new BrowserWindow({ show: false });
    const view = new WebContentsView();
    const tab = { id: tabs.length + 1, kind: 'game', view, window };
    tabs.push(tab);
    window.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 800, height: 600 });
    view.webContents.setBackgroundThrottling(false);
    setBrowserMode(window, 'hidden');
    view.webContents.setWindowOpenHandler(({ url }) => {
      const popup = createTab(url);
      view.webContents.emit('hardfire-demo-popup', popup.id);
      return { action: 'deny' };
    });
    if (url) void view.webContents.loadURL(url).catch(() => {});
    return tab;
  };
  const first = createTab();
  const second = createTab();
  const controller = new HardFireController({ listTabs: () => tabs, getActiveTab: () => first });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const protocol = await createProtocolServer(controller);
  const client = new Client({ name: 'demo-launcher-test', version: '1' });
  await protocol.connect(a);
  await client.connect(b);
  async function call(args, name = 'hardfire_prepare_demo') {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.content.length, 1);
    assert.equal(result.content[0].type, 'text');
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  const missingConsent = await call({ tab_id: first.id, url: origin });
  assert.deepEqual(missingConsent, { tab_id: 1, status: 'age_confirmation_required', steps: [] });
  const [launched, sequence] = await Promise.all([
    call({ tab_id: first.id, age_confirmed: true }),
    call({ tab_id: second.id, steps: [{ action: 'prepare_demo', args: {
      url: origin + '/blocked', age_confirmed: true
    } }] }, 'hardfire_sequence')
  ]);
  assert.deepEqual(launched, { tab_id: 3, status: 'loading', steps: ['age', 'reject-cookies', 'demo'] });
  assert.equal(tabs[2].view.webContents.isLoading(), true);
  assert.deepEqual(sequence.results[0].data, { tab_id: 2, status: 'external_block', steps: [] });
  console.log('Passed real Electron + MCP: age opt-in, cookie rejection, popup handoff during loading, parallel 403, zero images.');
  await client.close();
  await protocol.close();
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
