'use strict';
// Relay HTTP: ejecuta una request con la sesión (cookies, red de Chromium) de una pestaña de juego.
// Solo atiende clientes locales sin cabecera Origin, para que ninguna página web pueda usarlo.

const MAX_BODY = 16 * 1024 * 1024;
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const FORBIDDEN = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'cookie']);

function relayError(message, code) { return Object.assign(new Error(message), { code }); }

function validate(input) {
  const { method = 'GET', url, headers = {}, body_b64, timeout_ms = 30000, max_bytes = MAX_BODY, set_cookies = [] } = input || {};
  const verb = String(method).toUpperCase();
  if (!METHODS.has(verb)) throw relayError('method not allowed', 'bad_method');
  let target;
  try { target = new URL(url); } catch { throw relayError('url must be absolute', 'bad_url'); }
  if (!['http:', 'https:'].includes(target.protocol)) throw relayError('url must be HTTP or HTTPS', 'bad_url');
  if (headers === null || typeof headers !== 'object' || Array.isArray(headers)) throw relayError('headers must be an object', 'bad_headers');
  const clean = {};
  const cookies = [];
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'cookie') { if (String(v).trim()) cookies.push({ url: target.href, cookie: String(v), pairs: true }); continue; }
    // Chromium sets the Sec-Fetch-* / Sec-CH-* headers itself and refuses them from callers.
    if (!FORBIDDEN.has(k.toLowerCase()) && !/^sec-(fetch|ch)-/i.test(k)) clean[k] = String(v);
  }
  if (!Array.isArray(set_cookies)) throw relayError('set_cookies must be an array', 'bad_cookies');
  for (const item of set_cookies) {
    if (!item || typeof item.url !== 'string' || typeof item.cookie !== 'string') throw relayError('set_cookies items need url and cookie', 'bad_cookies');
    cookies.push({ url: item.url, cookie: item.cookie, pairs: false });
  }
  const timeout = Math.min(Math.max(Number(timeout_ms) || 30000, 1000), 120000);
  const limit = Math.min(Math.max(Number(max_bytes) || MAX_BODY, 1024), MAX_BODY);
  const body = body_b64 == null || body_b64 === '' ? undefined : Buffer.from(String(body_b64), 'base64');
  if (body && (verb === 'GET' || verb === 'HEAD')) throw relayError('GET/HEAD cannot carry a body', 'bad_body');
  return { method: verb, url: target.href, headers: clean, body, timeout, limit, cookies };
}

async function readLimited(response, limit) {
  if (!response.body) return { bytes: Buffer.alloc(0), truncated: false };
  const reader = response.body.getReader();
  const chunks = []; let size = 0; let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = limit - size;
    if (value.length > room) { chunks.push(Buffer.from(value.subarray(0, room))); truncated = true; await reader.cancel().catch(() => {}); break; }
    chunks.push(Buffer.from(value)); size += value.length;
  }
  return { bytes: Buffer.concat(chunks), truncated };
}

// fetchImpl(url, init) — en Electron: webContents.session.fetch
// Convierte "a=1; b=2" (cabecera Cookie) o un Set-Cookie ("a=1; Path=/; Secure")
// en cookies de la sesión de la pestaña.
function parseCookies({ url, cookie, pairs }) {
  const parts = cookie.split(';').map(x => x.trim()).filter(Boolean);
  const split = part => { const i = part.indexOf('='); return i < 0 ? [part, ''] : [part.slice(0, i).trim(), part.slice(i + 1).trim()]; };
  if (pairs) return parts.map(split).filter(([name]) => name).map(([name, value]) => ({ url, name, value }));
  const [[name, value], ...attrs] = parts.map(split);
  if (!name) return [];
  const out = { url, name, value };
  for (const [k, v] of attrs) {
    const key = k.toLowerCase();
    if (key === 'path') out.path = v || '/';
    else if (key === 'domain') out.domain = v;
    else if (key === 'secure') out.secure = true;
    else if (key === 'httponly') out.httpOnly = true;
    else if (key === 'max-age' && Number.isFinite(Number(v))) out.expirationDate = Math.floor(Date.now() / 1000) + Number(v);
    else if (key === 'samesite') out.sameSite = ({ lax: 'lax', strict: 'strict', none: 'no_restriction' })[v.toLowerCase()] || 'unspecified';
  }
  return [out];
}

async function relay(fetchImpl, input) {
  const q = validate(input);
  if (q.cookies.length && typeof fetchImpl.setCookie === 'function') {
    for (const item of q.cookies) for (const c of parseCookies(item)) await fetchImpl.setCookie(c);
  }
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), q.timeout);
  try {
    const response = await fetchImpl(q.url, {
      method: q.method, headers: q.headers, body: q.body, redirect: 'manual',
      credentials: 'include', signal: abort.signal, bypassCustomProtocolHandlers: true
    });
    const { bytes, truncated } = await readLimited(response, q.limit);
    const headers = {};
    response.headers.forEach((v, k) => { if (k !== 'set-cookie') headers[k] = v; });
    return {
      status: response.status, url: response.url || q.url, headers,
      set_cookie: typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [],
      body_b64: bytes.toString('base64'), truncated
    };
  } catch (error) {
    if (abort.signal.aborted) throw relayError('relay timeout', 'timeout');
    throw relayError(error?.message || String(error), error?.code || 'fetch_failed');
  } finally { clearTimeout(timer); }
}

function toHeaders(raw) {
  const headers = new Headers();
  for (const [k, vs] of Object.entries(raw || {})) for (const v of [].concat(vs)) { try { headers.append(k, String(v)); } catch {} }
  return headers;
}

// session.fetch rechaza los 3xx con redirect:'manual' ("Redirect was cancelled").
// net.request permite devolver la redirección (status + Location) sin seguirla,
// con las cookies de la sesión de la pestaña.
function netFetch(net, ses, url, init) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, value) => { if (!done) { done = true; fn(value); } };
    // The request initiator is the target's own origin, so Chromium's CORP/CORB
    // checks treat it as same-origin; an explicit Origin header is still sent.
    let origin;
    try { origin = new URL(url).origin; } catch {}
    // An explicit cross-site Referer is only accepted with an unsafe-url policy.
    const hasReferer = Object.keys(init.headers || {}).some(k => k.toLowerCase() === 'referer');
    const req = net.request({ url, method: init.method, session: ses, useSessionCookies: true, redirect: 'manual', origin,
      ...(hasReferer ? { referrerPolicy: 'unsafe-url' } : {}) });
    for (const [k, v] of Object.entries(init.headers || {})) req.setHeader(k, v);
    const noBody = status => [101, 204, 205, 304].includes(status);
    if (init.signal) init.signal.addEventListener('abort', () => { if (!done) { try { req.abort(); } catch {} finish(reject, Object.assign(new Error('aborted'), { name: 'AbortError' })); } });
    req.on('redirect', (statusCode, method, redirectUrl, responseHeaders) => {
      const headers = toHeaders(responseHeaders);
      if (!headers.has('location')) headers.set('location', redirectUrl);
      try { req.abort(); } catch {}
      finish(resolve, new Response(null, { status: statusCode, headers }));
    });
    req.on('response', res => {
      const chunks = [];
      res.on('data', c => chunks.push(Buffer.from(c)));
      res.on('end', () => finish(resolve, new Response(noBody(res.statusCode) || !chunks.length ? null : Buffer.concat(chunks), { status: res.statusCode, headers: toHeaders(res.headers) })));
      res.on('error', e => finish(reject, e));
    });
    req.on('error', e => finish(reject, e));
    if (init.body) req.write(init.body);
    req.end();
  });
}

function tabFetch(controller, tabId) {
  const tab = controller.tabs.resolve(tabId);
  const ses = tab.view.webContents.session;
  let net = null;
  try { net = require('electron').net; } catch {}
  let impl;
  if (net && typeof net.request === 'function') impl = (url, init) => netFetch(net, ses, url, init);
  else if (typeof ses.fetch === 'function') impl = (url, init) => ses.fetch(url, init);
  else throw relayError('session.fetch unavailable', 'unsupported');
  impl.setCookie = c => ses.cookies.set(c);
  return impl;
}

function readJson(req, limit = 24 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(relayError('request too large', 'too_large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(relayError('invalid JSON', 'bad_json')); } });
    req.on('error', reject);
  });
}

// in_page: the request is made by the tab's own page (its main frame), as the
// game client does, for sites that only accept the page's own requests.
async function pageFetch(controller, input) {
  const q = validate(input);
  const wc = controller.tabs.resolve(input.tab_id).view.webContents;
  // frame_contains: run inside the frame whose address contains it (the game's iframe), else the main frame.
  let frame = wc.mainFrame;
  if (input.frame_contains) {
    frame = wc.mainFrame.framesInSubtree.find(f => f.url.includes(String(input.frame_contains)));
    if (!frame) throw relayError('frame not found', 'bad_frame');
  }
  const script = `(async () => {
    const r = await fetch(${JSON.stringify(q.url)}, {method: ${JSON.stringify(q.method)}, headers: ${JSON.stringify(q.headers)},
      body: ${q.body ? JSON.stringify(q.body.toString('utf8')) : 'undefined'}, credentials: ${JSON.stringify(input.credentials || 'same-origin')}, redirect: 'manual'});
    const buf = new Uint8Array(await r.arrayBuffer());
    let bin = ''; for (let i = 0; i < buf.length; i += 32768) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 32768));
    return {status: r.status, headers: Object.fromEntries(r.headers.entries()), body_b64: btoa(bin)};
  })()`;
  const out = await Promise.race([
    frame.executeJavaScript(script, true),
    new Promise((_, reject) => setTimeout(() => reject(relayError('page fetch timeout', 'timeout')), q.timeout)),
  ]).catch(error => { throw error.code ? error : relayError(`page fetch failed: ${error.message}`, 'fetch_failed'); });
  return { status: out.status, url: q.url, headers: out.headers, set_cookie: [], body_b64: out.body_b64, truncated: false };
}

// Manejador para POST /relay del servidor local.
async function handleRelayHttp(controller, req, res, json, pathname = '/relay') {
  if (req.headers.origin) return json(res, 403, { error: 'relay is for local clients only', code: 'origin_forbidden' });
  if (req.method !== 'POST') return json(res, 405, { error: 'use POST', code: 'bad_method' });
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'content-type must be application/json', code: 'bad_content_type' });
  try {
    const input = await readJson(req);
    if (pathname === '/relay/runner-tab') {
      // Only the dedicated runner process publishes its ephemeral loopback port.
      if (process.env.HARDFIRE_RUNNER_BROWSER !== '1' || req.socket.localPort !== 8766 ||
          req.headers.host !== '127.0.0.1:8766' || req.socket.remoteAddress !== '127.0.0.1') {
        return json(res, 403, { code: 'runner_instance_required' });
      }
      if (!Number.isInteger(input.tab_id)) throw relayError('tab_id required', 'bad_tab');
      const wc = controller.tabs.resolve(input.tab_id).view.webContents;
      const { app } = require('electron');
      const file = require('node:path').join(app.getPath('userData'), 'DevToolsActivePort');
      const port = Number((await require('node:fs/promises').readFile(file, 'utf8')).split('\n')[0]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw relayError('debug port unavailable', 'bad_port');
      const attached = wc.debugger.isAttached();
      if (!attached) wc.debugger.attach();
      try {
        const { targetInfo } = await wc.debugger.sendCommand('Target.getTargetInfo');
        return json(res, 200, { port, target_id: targetInfo.targetId });
      } finally {
        if (!attached) wc.debugger.detach();
      }
    }
    if (pathname === '/relay/capture') return json(res, 200, await require('./relay-capture').capture(controller, input));
    if (pathname === '/relay/cookies') {
      // Cookies of one tab's isolated session, to reuse a session a person opened.
      const ses = controller.tabs.resolve(input.tab_id).view.webContents.session;
      return json(res, 200, { cookies: await ses.cookies.get({}) });
    }
    if (pathname !== '/relay') {
      const route = require('./relay-ws').ROUTES[pathname];
      if (!route) return json(res, 404, { error: 'not found', code: 'not_found' });
      return json(res, 200, await route(controller, input));
    }
    const result = input.in_page ? await pageFetch(controller, input) : await relay(tabFetch(controller, input.tab_id), input);
    json(res, 200, result);
  } catch (error) {
    const status = error.code === 'tab_not_found' ? 404 : ['timeout'].includes(error.code) ? 504 : ['fetch_failed', 'ws_open_failed', 'ws_send_failed', 'request_failed', 'navigation_failed'].includes(error.code) ? 502 : 400;
    json(res, status, { error: error.message, code: error.code || 'relay_failed', available_tab_ids: error.available_tab_ids,
      handshake: error.handshake, close_code: error.close_code, closed: error.closed });
  }
}

module.exports = { relay, validate, tabFetch, netFetch, parseCookies, handleRelayHttp, MAX_BODY };
