'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const modes = ['normal', 'buy_bonus', 'ante_bet', 'autoplay', 'other'];
const capturesInProgress = new Set();
const roundRecorders = new Map();
const safeFields = new Set(['action', 'event', 'type', 'mode', 'nextMode', 'feature', 'buyFeature', 'bet', 'anteBet', 'autoplay', 'autoPlay', 'autoSpin', 'enabled', 'ended', 'userInput', 'interactive', 'request', 'result', 'gameMode']);

function decode(value) {
  if (typeof value !== 'string') return null;
  const input = value.trim().replace(/^42\d*(?=\[)/, '');
  try { return JSON.parse(input); } catch { return null; }
}

function safePayload(value, depth = 0) {
  if (depth > 7 || value == null) return null;
  if (typeof value === 'string') return /^[\w .:-]{1,48}$/.test(value) ? value : '[omitted]';
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 25).map(item => safePayload(item, depth + 1));
  return Object.fromEntries(Object.entries(value).filter(([key]) => safeFields.has(key)).map(([key, item]) => [key, safePayload(item, depth + 1)]));
}

function destination(raw) {
  try {
    const url = new URL(raw);
    const route = url.pathname.split('/').map(segment => segment.length > 36 || /^demo-\d+$/i.test(segment) ? ':redacted' : segment).join('/');
    return { origin: url.origin, path: route, queryKeys: [...new Set(url.searchParams.keys())].sort() };
  } catch { return null; }
}

function exchanges(captures, limit = 30) {
  const output = [];
  for (const entry of captures) {
    const route = destination(entry.url);
    if (!route) continue;
    const frames = new Map((entry.webSocketFrames || []).map(frame => [frame.id, frame]));
    if (/^wss?:/.test(entry.url)) {
      if (route.origin === 'wss://preprod.elaapi.com' && route.path.replace(/\/$/, '') === '/gateway-game/socket.io') {
        let pending = null;
        const observed = [];
        let ambiguous = false;
        for (const frame of frames.values()) {
          const packet = decode(frame.payloadData);
          if (!Array.isArray(packet)) continue;
          if (frame.direction === 'sent' && packet[0] === 'play') {
            if (pending) ambiguous = true;
            pending = packet;
          } else if (frame.direction === 'received' && pending && packet[0] === 'message' && packet[1]?.result && packet[1]?.spin_uid) {
            observed.push({ transport: 'ws', destination: route, request: safePayload(pending), response: safePayload(packet), pairing: 'ela-play-result', interactivePending: Boolean(Object.keys(packet[1].result.interactive || {}).length) });
            pending = null;
          }
        }
        if (!ambiguous) output.push(...observed);
        continue;
      }
      for (const pair of entry.webSocketTransactions || []) {
        const sent = frames.get(pair.requestFrameId);
        const received = frames.get(pair.responseFrameId);
        if (sent && received) output.push({ transport: 'ws', destination: route, request: safePayload(decode(sent.payloadData)), response: safePayload(decode(received.payloadData)), pairing: pair.match, kind: pair.kind });
      }
    } else if (entry.postData && !entry.base64Encoded) {
      output.push({ transport: 'http', destination: route, method: entry.method, status: entry.status, request: safePayload(decode(entry.postData)), response: safePayload(decode(entry.responseBody)) });
    }
  }
  return output.slice(0, limit);
}

function roundProgress(observed, controlId) {
  const entry = observed.findIndex(item => item.request?.[1]?.request?.buyFeature === controlId);
  if (entry < 0) return { state: 'waiting_for_purchase', responses: 0 };
  const steps = observed.slice(entry);
  const terminal = steps.findIndex(item => {
    const result = item.response?.[1]?.result;
    const phase = result?.nextMode ?? result?.mode;
    return result?.ended === true && phase === 'base' && !item.interactivePending;
  });
  return { state: terminal < 0 ? 'in_progress' : 'closed', responses: terminal < 0 ? steps.length : terminal + 1 };
}

async function startRoundRecorder(browser) {
  const { HarRecorder } = require('./har-recorder');
  const tab = browser._tab();
  const wc = browser._wc(tab);
  const recorder = new HarRecorder(wc, {
    networkTap: tab.networkTap || browser.networkTap(), gameOnly: true,
    cdpSessionsProvider: () => tab.runtimeController?.getSessionIds?.() || [],
    webSocketSnapshotProvider: () => tab.runtimeController?.getWebSocketSnapshot?.() || []
  });
  await recorder.start();
  return {
    read: () => recorder.toJSON().log.entries.map(entry => browser._captureFromEntry(entry)),
    stop: async () => (await recorder.stop()).log.entries.map(entry => browser._captureFromEntry(entry)),
    onClosed: callback => wc.once('destroyed', callback)
  };
}

function field(value, keys) {
  if (value === null || typeof value !== 'object') return undefined;
  return keys.reduce((current, key) => current?.[key], value);
}

function matches(value, expectation) {
  const keys = expectation.path.split('.');
  if (keys.some(key => key !== '0' && key !== '1' && !safeFields.has(key))) return false;
  return field(value, keys) === expectation.equals;
}

function decide(mode, list, request, response, uiOnly, observedMode) {
  const autoplay = list.some(item => /"(?:autoplay|autoPlay|autoSpin)":(?:true|[1-9])|"(?:action|event)":"(?:autoPlay|autoplay|autoSpin)"/i.test(JSON.stringify(item.request)));
  if (mode !== 'autoplay' && (autoplay || observedMode === 'autoplay')) return 'wrong_control';
  if (uiOnly) return 'ui_only';
  if (!request || !response) return 'needs_evidence';
  const qualifying = list.filter(item => (!item.status || item.status < 400) && matches(item.request, request) && matches(item.response, response));
  return qualifying.length === 1 && (mode === 'normal' || observedMode === mode) ? 'verified' : 'needs_evidence';
}

function coverageFor(mapping, control) {
  const attempts = mapping.actions.filter(action => action.control_id === control.id);
  if (control.mode !== 'ante_bet') return attempts.some(action => action.status === 'verified');
  return attempts.some(action => action.stage === 'play' && action.status === 'verified' && action.activation_id);
}

function createMapping({ scoped, register, z, text, output, startRecorder = startRoundRecorder }) {
  const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
  const mode = z.enum(modes);
  const reading = z.object({ path: z.string().max(100), equals: z.union([z.string().max(48), z.number(), z.boolean(), z.null()]) });
  const file = mapping => path.join(output, `${mapping}.json`);
  const load = mapping => JSON.parse(fs.readFileSync(file(mapping), 'utf8'));
  function save(mapping, value) {
    fs.mkdirSync(output, { recursive: true });
    const temp = file(mapping) + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(value, null, 2));
    fs.renameSync(temp, file(mapping));
  }
  function summary(value) {
    const coverage = value.expected.map(item => ({ ...item, status: coverageFor(value, item) ? 'verified' : 'to_verify' }));
    return { mapping_id: value.id, file: file(value.id), complete: coverage.every(item => item.status === 'verified'), coverage };
  }
  register('hardfire_qa_start', 'Start a QA map from the known game modes. Include each buy or ante bet variant by its own ID. Unknown controls remain to_verify.', {
    provider: id, game: id, expected: z.array(z.object({ id, mode })).min(1).max(60)
  }, false, args => {
    if (new Set(args.expected.map(item => item.id)).size !== args.expected.length) throw Error('Duplicate control IDs');
    const mapping = { version: 1, id: randomUUID(), provider: args.provider, game: args.game, expected: args.expected, actions: [] };
    save(mapping.id, mapping);
    return text(summary(mapping));
  });
  register('hardfire_qa_capture', 'Click one known DEMO control and save a reusable QA record. Use normalized viewport coordinates, give its phase and expected observable request/response. UI-only clicks do not verify coverage. If autoplay was observed by the tester, set observed_mode to autoplay.', {
    mapping_id: id, control_id: id, phase: id, rx: z.number().min(0).max(1), ry: z.number().min(0).max(1),
    wait_ms: z.number().int().min(5000).max(30000).default(5000), observed_mode: mode.optional(),
    stage: z.enum(['single', 'activate', 'play']).default('single'), activation_evidence: z.string().trim().min(1).max(140).optional(),
    request_expectation: reading.optional(), response_expectation: reading.optional(), ui_only: z.boolean().default(false)
  }, false, async args => {
    const mapping = load(args.mapping_id);
    const control = mapping.expected.find(item => item.id === args.control_id);
    if (!control) throw Error('Control was not declared in the game plan');
    if ((control.mode === 'ante_bet') !== (args.stage !== 'single')) throw Error('Ante bet requires activate followed by play');
    if (control.mode === 'ante_bet' && args.stage === 'play' && (args.ui_only || !args.request_expectation || !args.response_expectation || !args.activation_evidence)) throw Error('Ante bet play requires evidence that the toggle is on, plus request and response expectations');
    const browser = scoped(args);
    const state = await browser.status();
    const url = new URL(state.url);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    const demo = url.hostname === 'preprod.elaapi.com' && /^demo-\d+$/.test(url.searchParams.get('session') || '');
    if ((!local && !demo) || !state.connected || state.recording) throw Error('Select a local QA game or public ELA demo with HAR recording stopped');
    const activation = mapping.actions.at(-1);
    const documentKey = require('node:crypto').createHash('sha256').update(state.url).digest('hex');
    if (args.stage === 'play' && !(activation?.control_id === control.id && activation.stage === 'activate' && activation.status === 'activation_clicked' && activation.document_key === documentKey && activation.tab_id === state.tab_id)) throw Error('First record the ante bet activation on this tab');
    const locks = [mapping.id, `tab:${state.tab_id}`];
    if ([...roundRecorders.values()].some(entry => entry.tabId === state.tab_id)) throw Error('Use normal browser clicks during continuous recording');
    if (locks.some(key => capturesInProgress.has(key))) throw Error('A capture is already running for this mapping or tab');
    locks.forEach(key => capturesInProgress.add(key));
    try {
      const { captures } = await browser.triggerAndCapture({ rx: args.rx, ry: args.ry, wait_ms: args.wait_ms, url_contains: '' });
      const observed = exchanges(captures);
      let status = decide(control.mode, observed, args.request_expectation, args.response_expectation, args.ui_only, args.observed_mode);
      if (args.stage === 'activate' && status !== 'wrong_control') status = 'activation_clicked';
      const action = { id: randomUUID(), control_id: control.id, mode: control.mode, phase: args.phase, stage: args.stage, status, observed_mode: args.observed_mode,
        document_key: documentKey, tab_id: state.tab_id, activation_id: args.stage === 'play' ? activation.id : undefined, activation_evidence: args.activation_evidence,
        locator: { type: 'viewport_relative', x: args.rx, y: args.ry, viewport: state.viewport },
        expected: { request: args.request_expectation, response: args.response_expectation }, wait_ms: args.wait_ms, exchanges: observed };
      mapping.actions.push(action);
      save(mapping.id, mapping);
      return text({ ...summary(mapping), action: { control_id: control.id, status, exchanges: observed.length } });
    } finally { locks.forEach(key => capturesInProgress.delete(key)); }
  });
  register('hardfire_qa_report', 'Return the file and coverage of a saved QA mapping without clicking or analyzing an image.', { mapping_id: id }, true, args => text(summary(load(args.mapping_id))));
  register('hardfire_qa_round_start', 'Start continuous passive recording before confirming a purchase in a public ELA demo. No click, screenshot or fixed timeout. Use ordinary browser controls and poll hardfire_qa_round_status independently.', { mapping_id: id, control_id: id }, false, async args => {
    const mapping = load(args.mapping_id);
    if (!mapping.expected.some(control => control.id === args.control_id && control.mode === 'buy_bonus')) throw Error('Select a declared bonus purchase');
    const browser = scoped(args);
    const state = await browser.status();
    const url = new URL(state.url);
    if (!state.connected || state.recording || url.hostname !== 'preprod.elaapi.com' || !/^demo-\d+$/.test(url.searchParams.get('session') || '')) throw Error('Select a public ELA demo with HAR recording stopped');
    if (capturesInProgress.has(`tab:${state.tab_id}`) || roundRecorders.has(mapping.id) || [...roundRecorders.values()].some(entry => entry.tabId === state.tab_id)) throw Error('A QA recording already owns this map or tab');
    const entry = { tabId: state.tab_id, controlId: args.control_id, recorder: null };
    roundRecorders.set(mapping.id, entry);
    try {
      entry.recorder = await startRecorder(browser);
      entry.recorder.onClosed?.(() => { roundRecorders.delete(mapping.id); });
    } catch (error) {
      roundRecorders.delete(mapping.id);
      throw error;
    }
    return text({ mapping_id: mapping.id, tab_id: state.tab_id, recording: true });
  });
  for (const [operation, description] of [
    ['status', 'Read and save continuous QA round progress as text; never stops recording or takes a screenshot.'],
    ['stop', 'Explicitly stop the continuous QA round recording and save all observed exchanges, even if unfinished.']
  ]) {
    register(`hardfire_qa_round_${operation}`, description, { mapping_id: id }, false, async args => {
      const entry = roundRecorders.get(args.mapping_id);
      if (!entry?.recorder || entry.stopping) throw Error('No available continuous recording for this map');
      const stopping = operation === 'stop';
      if (stopping) entry.stopping = true;
      try {
        const captured = stopping ? await entry.recorder.stop() : entry.recorder.read();
        const observed = exchanges(captured, Infinity);
        const progress = roundProgress(observed, entry.controlId);
        const mapping = load(args.mapping_id);
        mapping.rounds ??= {};
        mapping.rounds[entry.controlId] = { ...progress, recording: !stopping, exchanges: observed };
        save(mapping.id, mapping);
        return text({ mapping_id: mapping.id, control_id: entry.controlId, ...progress, recording: !stopping, file: file(mapping.id) });
      } finally {
        if (stopping) roundRecorders.delete(args.mapping_id);
      }
    });
  }
}

module.exports = { createMapping, exchanges, decide, coverageFor, roundProgress };
