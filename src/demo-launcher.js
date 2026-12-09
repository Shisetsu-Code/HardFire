'use strict';

const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const { boundedOperation } = require('./browser-operation');

function classifyControl(value) {
  const label = value.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ')
    .replace(/[.!]+$/, '');
  if (/^(?:yes,? )?i(?:'m| am) (?:over (?:the age of )?18|18(?: years)? (?:or older|or over)|18\+)$/.test(label) ||
      /^(?:sí,? )?(?:soy mayor de 18(?: años)?|tengo 18 años o más)$/.test(label)) return 'age';
  if (/^(?:reject all(?: cookies)?|decline(?: all)? cookies|only necessary cookies|necessary cookies only|rechazar(?: todas(?: las cookies)?| cookies)|solo (?:las )?cookies necesarias)$/.test(label)) return 'reject-cookies';
  if (/^(?:accept all(?: cookies)?|accept cookies|allow all cookies|aceptar(?: todas(?: las cookies)?| cookies))$/.test(label)) return 'accept-cookies';
  if (/^(?:(?:play|try|launch) (?:the )?(?:free )?demo|demo|play for fun|try for free|jugar demo|probar demo|jugar gratis|jugar por diversión)$/.test(label)) return 'demo';
}

function inspectDocument(classify, selected) {
  const visible = element => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && element.checkVisibility({
      checkOpacity: true, checkVisibilityCSS: true
    });
  };
  const normalized = value => value.replace(/\s+/g, ' ').trim();
  const body = normalized((document.body?.innerText || '').slice(0, 12000));
  const blocked = /verify (?:that )?you are human|checking your browser|security verification|access denied|just a moment|attention required.*cloudflare|not available in your (?:country|region)|missing\/invalid launch parameters|403 forbidden/i.test(document.title + ' ' + body);
  const cookies = /\bcookies?\b/i.test(body);
  const age = /\b(?:age verification|legal age|over (?:the age of )?18|18 years|mayor de 18|18 años)\b|\b18\s*\+/i.test(body);
  const controls = [];
  const nodes = document.querySelectorAll('button,a[href],[role="button"],input[type="button"],input[type="submit"]');
  for (const [index, element] of Array.from(nodes).slice(0, 1500).entries()) {
    if (!visible(element) || element.matches(':disabled,[aria-disabled="true"]') ||
        element.closest('[inert],[aria-hidden="true"]')) continue;
    const label = normalized(element.getAttribute('aria-label') || element.innerText || element.value || '');
    const kind = classify(label);
    if (!kind || (kind === 'age' && !age) || (kind.endsWith('-cookies') && !cookies)) continue;
    if (selected && selected.index === index && selected.kind === kind && selected.label === label && !blocked) {
      return element;
    }
    controls.push({ index, kind, label });
  }
  if (selected) return null;
  const loading = Array.from(document.querySelectorAll('progress,[role="progressbar"],#loading,#preloader,[data-game-loading]'))
    .some(visible) || /^(?:loading(?: (?:game|assets|features))?|cargando(?: juego)?)\s*[.…]*\s*(?:\d{1,3}\s*%)?$/i
    .test(body.replace(/\s+(?:powered by|©).*$/i, ''));
  const surface = Array.from(document.querySelectorAll('canvas')).some(element => {
    const rect = element.getBoundingClientRect();
    return rect.width >= 250 && rect.height >= 150 && visible(element);
  });
  return { controls, loading, surface, blocked };
}

async function runDemoLauncher({ inspect, click, pause = () => delay(450), ageConfirmed = false,
  cookieChoice = 'reject', attempts = 18 }) {
  const steps = [];
  const clickedControls = new Set();
  let lastStatus = 'launcher_unrecognized';
  let clearSurface = false;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const observation = await inspect();
    if (observation.status) return { status: observation.status, steps };
    if (observation.blocked) return { status: 'external_block', steps };
    const { controls, loading, surface } = observation;
    const ofKind = kind => controls.filter(control => control.kind === kind);
    const cookieKind = cookieChoice + '-cookies';
    const age = ofKind('age');
    const cookies = ofKind(cookieKind);
    if (age.length && !ageConfirmed) return { status: 'age_confirmation_required', steps };
    if (!age.length && !cookies.length && controls.some(control => control.kind.endsWith('-cookies'))) {
      return { status: 'cookie_choice_required', steps };
    }
    const candidates = age.length ? age : cookies.length ? cookies : ofKind('demo');
    if (candidates.length > 1) return { status: 'ambiguous_control', steps, control: candidates[0].kind };
    const [control] = candidates;
    if (control) {
      clearSurface = false;
      lastStatus = 'waiting_for_' + control.kind;
      const key = JSON.stringify([control.context, control.kind]);
      if (!clickedControls.has(key)) {
        if (steps.length >= 6) return { status: 'launcher_step_limit', steps };
        const clicked = await click(control);
        if (clicked !== false) {
          clickedControls.add(key);
          steps.push(control.kind);
        }
      }
    } else {
      if (loading) return { status: 'loading', steps };
      if (surface && clearSurface) return { status: 'game_surface', steps };
      clearSurface = surface;
      lastStatus = 'launcher_unrecognized';
    }
    if (attempt + 1 < attempts) await pause();
  }
  return { status: lastStatus, steps };
}

async function probe(page, signal) {
  const { connection } = page;
  const frames = await connection.frames();
  signal.throwIfAborted();
  const observations = await Promise.all(frames.filter(frame => frame.supported).slice(0, 12).map(async frame => {
    try {
      const { executionContextId } = await connection.send('Page.createIsolatedWorld',
        { frameId: frame.id, worldName: 'hardfire-automation' }, frame.sessionId);
      signal.throwIfAborted();
      const expression = '(' + inspectDocument + ')(' + classifyControl + ',null)';
      const result = await connection.send('Runtime.evaluate',
        { expression, contextId: executionContextId, returnByValue: true }, frame.sessionId);
      const observation = result.result?.value;
      return observation && {
        ...observation,
        controls: observation.controls.map(control => ({
          ...control, frame, executionContextId, context: frame.id + ':' + frame.url?.split(/[?#]/, 1)[0]
        }))
      };
    } catch (error) {
      signal.throwIfAborted();
      if (error.code) throw error;
    }
  }));
  const available = observations.filter(Boolean);
  return {
    controls: available.flatMap(observation => observation.controls),
    blocked: available.some(observation => observation.blocked),
    loading: available.some(observation => observation.loading),
    surface: available.some(observation => observation.surface)
  };
}

async function clickControl(page, control, signal) {
  const { connection, references, actions } = page;
  const { frame, executionContextId, index, kind, label } = control;
  const objectGroup = 'hardfire-demo-' + randomUUID();
  const generation = connection.generation;
  try {
    const expression = '(' + inspectDocument + ')(' + classifyControl + ',' + JSON.stringify({ index, kind, label }) + ')';
    const result = await connection.send('Runtime.evaluate', { expression, contextId: executionContextId, objectGroup }, frame.sessionId);
    const objectId = result.result?.objectId;
    if (!objectId || result.exceptionDetails || generation !== connection.generation) return false;
    const { node } = await connection.send('DOM.describeNode', { objectId }, frame.sessionId);
    signal.throwIfAborted();
    if (generation !== connection.generation) return false;
    await actions.click(references.add(frame.id, node.backendNodeId), { signal });
  } catch (error) {
    if (['stale_ref', 'not_actionable'].includes(error.code)) return false;
    throw error;
  } finally {
    await connection.send('Runtime.releaseObjectGroup', { objectGroup }, frame.sessionId).catch(() => {});
  }
}

const active = new WeakSet();
async function prepareDemo(controller, args, requestSignal) {
  const { tab_id: tabId, url, age_confirmed: ageConfirmed, cookie_choice: cookieChoice } = args;
  const source = controller.withTab(tabId);
  const sourcePage = source.page();
  if (active.has(sourcePage)) return { tab_id: tabId, status: 'launcher_busy', steps: [] };
  if (url) {
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error('Expected a public HTTP(S) demo URL without credentials');
    }
  }
  return boundedOperation(async timeoutSignal => {
    const signal = requestSignal ? AbortSignal.any([requestSignal, timeoutSignal]) : timeoutSignal;
    let currentId = tabId;
    let page = sourcePage;
    let followingDemo = false;
    const popups = new Set();
    const onPopup = id => { if (followingDemo) popups.add(id); };
    const held = new Set([sourcePage]);
    active.add(sourcePage);
    sourcePage.connection.wc.on('hardfire-demo-popup', onPopup);
    try {
      signal.throwIfAborted();
      if (url) {
        try { await source.open(url, { signal, waitForDom: true }); }
        catch (error) {
          signal.throwIfAborted();
          if (error.code === 'navigation_timeout') throw error;
          return { tab_id: tabId, status: 'navigation_failed', steps: [] };
        }
      }
      const result = await runDemoLauncher({
        ageConfirmed, cookieChoice,
        inspect: async () => {
          signal.throwIfAborted();
          if (popups.size > 1) return { status: 'ambiguous_popup' };
          if (popups.size === 1 && currentId === tabId) {
            const [id] = popups;
            const next = controller.withTab(id).page();
            if (active.has(next)) return { status: 'launcher_busy' };
            currentId = id;
            page = next;
            active.add(next);
            held.add(next);
          }
          return probe(page, signal);
        },
        click: async control => {
          if (control.kind === 'demo') followingDemo = true;
          return clickControl(page, control, signal);
        },
        pause: () => delay(450, undefined, { signal })
      });
      return { tab_id: currentId, ...result };
    } finally {
      sourcePage.connection.wc.removeListener('hardfire-demo-popup', onPopup);
      for (const heldPage of held) active.delete(heldPage);
    }
  }, { timeoutMs: 25000, code: 'demo_launcher_timeout', details: { tab_id: tabId, outcome_unknown: true } });
}

module.exports = { classifyControl, runDemoLauncher, prepareDemo };
