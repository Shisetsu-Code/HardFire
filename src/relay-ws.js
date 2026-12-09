'use strict';
// Puente WebSocket del relay: abre el WebSocket real de Chromium dentro de una
// pestaña de juego (su partición de cookies y su red) y lo expone a runners
// locales por HTTP:
//   POST /relay/ws/open  {tab_id, url, headers, protocols}      -> {socket_id, protocol, status, headers, set_cookie}
//   POST /relay/ws/send  {socket_id, type:'text'|'binary', data} -> {ok}
//   POST /relay/ws/recv  {socket_id, after, timeout_ms}          -> {frames:[{s,t,d}], closed}
//   POST /relay/ws/close {socket_id, code, reason}               -> {ok}
// Los frames binarios viajan en base64. recv no descarta un frame hasta que el
// cliente confirma su número (after), así un poll cortado no pierde datos.

const FORBIDDEN = new Set(['host', 'connection', 'upgrade', 'content-length', 'sec-websocket-key',
  'sec-websocket-version', 'sec-websocket-extensions', 'sec-websocket-protocol']);

function wsError(message, code, extra = {}) { return Object.assign(new Error(message), { code }, extra); }

const PAGE_RUNTIME = `(() => {
  if (window.__hfws) return;
  const S = new Map(); let n = 0;
  const b64 = buf => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = d => { const bin = atob(d); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer; };
  window.__hfws = {
    open(url, protocols, ms) {
      return new Promise(resolve => {
        const id = ++n; let seq = 0; let opened = false;
        let ws;
        try { ws = protocols && protocols.length ? new WebSocket(url, protocols) : new WebSocket(url); }
        catch (e) { resolve({ error: String(e && e.message || e) }); return; }
        ws.binaryType = 'arraybuffer';
        const st = { ws, q: [], waiters: [], closed: null };
        S.set(id, st);
        const wake = () => { const w = st.waiters.splice(0); w.forEach(fn => fn()); };
        const timer = setTimeout(() => { if (!opened) { try { ws.close(); } catch {} S.delete(id); resolve({ error: 'open timeout' }); } }, ms);
        ws.onopen = () => { opened = true; clearTimeout(timer); resolve({ id, protocol: ws.protocol }); };
        ws.onmessage = e => { st.q.push(typeof e.data === 'string' ? { s: ++seq, t: 'text', d: e.data } : { s: ++seq, t: 'binary', d: b64(e.data) }); wake(); };
        ws.onclose = e => { st.closed = { code: e.code, reason: e.reason, clean: e.wasClean }; wake();
          if (!opened) { clearTimeout(timer); S.delete(id); resolve({ error: 'closed before open', close_code: e.code }); } };
        ws.onerror = () => {};
      });
    },
    send(id, t, d) { const st = S.get(id); if (!st) return { error: 'unknown socket' };
      if (st.ws.readyState !== 1) return { error: 'socket not open', closed: st.closed };
      st.ws.send(t === 'text' ? d : unb64(d)); return { ok: true, buffered: st.ws.bufferedAmount }; },
    recv(id, after, ms) {
      const st = S.get(id); if (!st) return Promise.resolve({ error: 'unknown socket' });
      st.q = st.q.filter(f => f.s > after);
      const out = () => ({ frames: st.q.slice(), closed: st.closed });
      if (st.q.length || st.closed) return Promise.resolve(out());
      return new Promise(resolve => {
        const finish = () => {
          clearTimeout(timer);
          const index = st.waiters.indexOf(finish);
          if (index >= 0) st.waiters.splice(index, 1);
          resolve(out());
        };
        const timer = setTimeout(finish, ms);
        st.waiters.push(finish);
      });
    },
    close(id, code, reason) { const st = S.get(id); if (!st) return { ok: true };
      try { st.ws.close(code || 1000, reason || ''); } catch { try { st.ws.close(); } catch {} } return { ok: true }; }
  };
})();`;

const sessionOpens = new WeakMap();

function normalize(url) { return new URL(url).href; }

function hookSession(ses) {
  if (sessionOpens.has(ses)) return sessionOpens.get(ses);
  const pending = new Map();
  sessionOpens.set(ses, pending);
  const filter = { urls: ['ws://*/*', 'wss://*/*'] };
  ses.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    const key = normalize(details.url);
    const opening = pending.get(key);
    if (!opening || opening.requestId !== undefined || details.webContentsId !== opening.owner) return callback({});
    opening.requestId = details.id;
    const extra = opening.headers;
    const requestHeaders = { ...details.requestHeaders };
    for (const [k, v] of Object.entries(extra)) {
      for (const existing of Object.keys(requestHeaders)) if (existing.toLowerCase() === k.toLowerCase()) delete requestHeaders[existing];
      requestHeaders[k] = v;
    }
    callback({ requestHeaders });
  });
  ses.webRequest.onHeadersReceived(filter, (details, callback) => {
    const opening = pending.get(normalize(details.url));
    if (!opening || opening.requestId !== details.id || opening.owner !== details.webContentsId) return callback({});
    const headers = {}; const setCookie = [];
    for (const [k, vs] of Object.entries(details.responseHeaders || {})) {
      if (k.toLowerCase() === 'set-cookie') setCookie.push(...[].concat(vs)); else headers[k.toLowerCase()] = [].concat(vs).join(', ');
    }
    opening.handshake = { status: details.statusCode, headers, set_cookie: setCookie };
    callback({});
  });
  return pending;
}

function socketParts(socketId) {
  const m = /^(\d+):(\d+)$/.exec(String(socketId || ''));
  if (!m) throw wsError('socket_id must be "<tab>:<n>"', 'bad_socket');
  return { tabId: Number(m[1]), id: Number(m[2]) };
}

async function pageCall(controller, tabId, expression) {
  const tab = controller.tabs.resolve(tabId);
  const wc = tab.view.webContents;
  await wc.executeJavaScript(PAGE_RUNTIME, true);
  return { tab, result: await wc.executeJavaScript(expression, true) };
}

async function wsOpen(controller, input) {
  const { tab_id, url, headers = {}, protocols = [], timeout_ms = 30000 } = input || {};
  let target;
  try { target = new URL(url); } catch { throw wsError('url must be absolute', 'bad_url'); }
  if (!['ws:', 'wss:'].includes(target.protocol)) throw wsError('url must be WS or WSS', 'bad_url');
  if (headers === null || typeof headers !== 'object' || Array.isArray(headers)) throw wsError('headers must be an object', 'bad_headers');
  const list = [].concat(protocols || []).map(String).filter(Boolean);
  const tab = controller.tabs.resolve(tab_id);
  const ses = tab.view.webContents.session;
  const pending = hookSession(ses);
  const key = target.href;
  const extra = {};
  for (const [k, v] of Object.entries(headers)) if (!FORBIDDEN.has(k.toLowerCase())) extra[k] = String(v);
  // Cookies de la pestaña para ese host, más las que mande el runner (ganan las del runner).
  const merged = new Map();
  const httpUrl = key.replace(/^ws/, 'http');
  for (const c of await ses.cookies.get({ url: httpUrl }).catch(() => [])) merged.set(c.name, c.value);
  for (const k of Object.keys(extra)) {
    if (k.toLowerCase() !== 'cookie') continue;
    for (const part of extra[k].split(';')) { const i = part.indexOf('='); if (i > 0) merged.set(part.slice(0, i).trim(), part.slice(i + 1).trim()); }
    delete extra[k];
  }
  if (merged.size) extra.Cookie = [...merged].map(([n, v]) => `${n}=${v}`).join('; ');
  if (pending.has(key)) throw wsError('open already pending on this session and URL', 'ws_open_pending');
  const opening = { headers: extra, owner: tab.view.webContents.id };
  pending.set(key, opening);
  const ms = Math.min(Math.max(Number(timeout_ms) || 30000, 1000), 120000);
  let result;
  try {
    ({ result } = await pageCall(controller, tab_id, `window.__hfws.open(${JSON.stringify(key)}, ${JSON.stringify(list)}, ${ms})`));
  } finally { pending.delete(key); }
  const handshake = opening.handshake || null;
  if (!result || result.error) {
    throw wsError(`websocket open failed: ${result ? result.error : 'no result'}`, 'ws_open_failed', { handshake, close_code: result && result.close_code });
  }
  return { socket_id: `${tab_id}:${result.id}`, protocol: result.protocol || '', status: handshake ? handshake.status : 101,
    headers: handshake ? handshake.headers : {}, set_cookie: handshake ? handshake.set_cookie : [] };
}

async function wsSend(controller, input) {
  const { tabId, id } = socketParts(input && input.socket_id);
  const type = input.type === 'binary' ? 'binary' : 'text';
  if (typeof input.data !== 'string') throw wsError('data must be a string', 'bad_body');
  const { result } = await pageCall(controller, tabId, `window.__hfws.send(${id}, ${JSON.stringify(type)}, ${JSON.stringify(input.data)})`);
  if (result && result.error) throw wsError(result.error, 'ws_send_failed', { closed: result.closed });
  return result;
}

async function wsRecv(controller, input) {
  const { tabId, id } = socketParts(input && input.socket_id);
  const after = Math.max(Number(input.after) || 0, 0);
  const ms = Math.min(Math.max(Number(input.timeout_ms) || 20000, 0), 60000);
  const { result } = await pageCall(controller, tabId, `window.__hfws.recv(${id}, ${after}, ${ms})`);
  if (result && result.error) throw wsError(result.error, 'ws_unknown');
  return result;
}

async function wsClose(controller, input) {
  const { tabId, id } = socketParts(input && input.socket_id);
  const code = Number(input.code) || 1000;
  const { result } = await pageCall(controller, tabId, `window.__hfws.close(${id}, ${code}, ${JSON.stringify(String(input.reason || ''))})`);
  return result;
}

const ROUTES = { '/relay/ws/open': wsOpen, '/relay/ws/send': wsSend, '/relay/ws/recv': wsRecv, '/relay/ws/close': wsClose };

module.exports = { ROUTES, wsOpen, wsSend, wsRecv, wsClose, PAGE_RUNTIME };
