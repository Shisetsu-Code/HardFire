'use strict';
// Captura de arranque: abre una URL en la pestaña de juego del runner, deja que
// el cliente oficial cargue en Chromium y devuelve la primera request que
// coincida (URL que contiene `url_contains` y método), con su respuesta.
// Sirve a proveedores cuyo cliente genera la sesión (huella, token) en el
// navegador. No hace clics ni cambia la página.
//   POST /relay/capture {tab_id, url, url_contains, method='POST', timeout_ms}
//   -> {request:{url,method,headers,post_data}, response:{status,headers,body,base64}, page_url}

function captureError(message, code) { return Object.assign(new Error(message), { code }); }

async function capture(controller, input) {
  const { tab_id, url, url_contains, method = 'POST', timeout_ms = 45000, count = 1, status } = input || {};
  const wanted = Math.min(Math.max(Number(count) || 1, 1), 5);
  let target;
  try { target = new URL(url); } catch { throw captureError('url must be absolute', 'bad_url'); }
  if (target.protocol !== 'https:') throw captureError('url must be HTTPS', 'bad_url');
  if (typeof url_contains !== 'string' || !url_contains) throw captureError('url_contains required', 'bad_filter');
  const verb = String(method).toUpperCase();
  const tab = controller.tabs.resolve(tab_id);
  const wc = tab.view.webContents;
  const dbg = wc.debugger;
  let attachedHere = false;
  if (!dbg.isAttached()) { dbg.attach('1.3'); attachedHere = true; }
  const ms = Math.min(Math.max(Number(timeout_ms) || 45000, 5000), 120000);
  const pending = new Map();
  const finished = [];
  let done = false;
  try {
    await dbg.sendCommand('Network.enable', { maxPostDataSize: 1024 * 1024 });
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(reject, captureError('no matching request before timeout', 'timeout')), ms);
      function finish(fn, value) {
        if (done) return;
        done = true; clearTimeout(timer); dbg.removeListener('message', onMessage); fn(value);
      }
      async function onMessage(_event, name, params, sessionId) {
        try {
          if (name === 'Network.requestWillBeSent') {
            const r = params.request;
            if ((verb === 'ANY' || r.method === verb) && r.url.includes(url_contains) && pending.size < wanted) {
              let post = r.postData;
              if (post === undefined && r.hasPostData) {
                post = (await dbg.sendCommand('Network.getRequestPostData', { requestId: params.requestId }, sessionId || undefined).catch(() => ({}))).postData;
              }
              pending.set(params.requestId, { request: { url: r.url, method: r.method, headers: r.headers, post_data: post ?? null } });
            }
          } else if (name === 'Network.responseReceived' && pending.has(params.requestId)) {
            // With `status`, a non-matching answer (a challenge page, a 403) is skipped and the wait goes on.
            if (status !== undefined && params.response.status !== Number(status)) pending.delete(params.requestId);
            else pending.get(params.requestId).response = { status: params.response.status, headers: params.response.headers };
          } else if (name === 'Network.loadingFinished' && pending.has(params.requestId)) {
            const entry = pending.get(params.requestId);
            // Some bodies (documents in other-process iframes) cannot be read; the match still counts.
            const body = await dbg.sendCommand('Network.getResponseBody', { requestId: params.requestId }, sessionId || undefined).catch(() => ({ body: null, base64Encoded: false }));
            entry.response = { ...(entry.response || {}), body: body.body, base64: Boolean(body.base64Encoded) };
            finished.push(entry);
            if (finished.length >= wanted) finish(resolve, { ...finished[0], all: finished });
          } else if (name === 'Network.loadingFailed' && pending.has(params.requestId)) {
            finish(reject, captureError(`matching request failed: ${params.errorText}`, 'request_failed'));
          }
        } catch (error) { finish(reject, captureError(String(error?.message || error), 'capture_failed')); }
      }
      dbg.on('message', onMessage);
      wc.loadURL(target.href).catch(error => {
        // A failed main document still lets a client-side request arrive; only fail fast on hard errors.
        if (!/ERR_ABORTED/.test(String(error?.message))) finish(reject, captureError(`navigation failed: ${error.message}`, 'navigation_failed'));
      });
    });
    return { ...result, page_url: wc.getURL() };
  } finally {
    if (attachedHere) {
      await dbg.sendCommand('Network.disable').catch(() => {});
      try { dbg.detach(); } catch {}
    }
  }
}

module.exports = { capture };
