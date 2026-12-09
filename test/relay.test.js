'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { relay, validate, handleRelayHttp } = require('../src/relay');

function server(handler) {
  return new Promise(resolve => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

test('relay forwards method, headers and body and returns the response', async () => {
  let seen;
  const s = await server((req, res) => {
    const chunks = []; req.on('data', c => chunks.push(c));
    req.on('end', () => {
      seen = { method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString() };
      res.setHeader('set-cookie', ['a=1; Path=/', 'b=2; Path=/']);
      res.writeHead(201, { 'x-demo': 'si' }); res.end('{"saldo":1000}');
    });
  });
  const url = `http://127.0.0.1:${s.address().port}/spin`;
  const r = await relay(fetch, { method: 'post', url, headers: { 'x-a': '1', Cookie: 'no', Host: 'x' }, body_b64: Buffer.from('{"bet":1}').toString('base64') });
  s.close();
  assert.equal(r.status, 201);
  assert.equal(Buffer.from(r.body_b64, 'base64').toString(), '{"saldo":1000}');
  assert.equal(r.headers['x-demo'], 'si');
  assert.equal(seen.method, 'POST');
  assert.equal(seen.headers['x-a'], '1');
  assert.equal(seen.headers.cookie, undefined);
  assert.equal(seen.body, '{"bet":1}');
  assert.equal(r.truncated, false);
});

test('relay does not follow redirects and truncates large bodies', async () => {
  const s = await server((req, res) => {
    if (req.url === '/r') { res.writeHead(302, { location: '/big' }); return res.end(); }
    res.end('x'.repeat(5000));
  });
  const base = `http://127.0.0.1:${s.address().port}`;
  const r1 = await relay(fetch, { url: base + '/r' });
  const r2 = await relay(fetch, { url: base + '/big', max_bytes: 1024 });
  s.close();
  assert.equal(r1.status, 302);
  assert.equal(r1.headers.location, '/big');
  assert.equal(Buffer.from(r2.body_b64, 'base64').length, 1024);
  assert.equal(r2.truncated, true);
});

test('validate rejects unsafe input', () => {
  assert.throws(() => validate({ url: 'file:///c:/x' }), /HTTP or HTTPS/);
  assert.throws(() => validate({ url: 'nope' }), /absolute/);
  assert.throws(() => validate({ url: 'http://a/', method: 'TRACE' }), /method/);
  assert.throws(() => validate({ url: 'http://a/', body_b64: 'eA==' }), /GET\/HEAD/);
});

test('HTTP handler refuses browser pages (Origin header) and non-JSON', async () => {
  const out = [];
  const json = (res, status, body) => out.push([status, body.code]);
  await handleRelayHttp({}, { headers: { origin: 'https://evil.example' }, method: 'POST' }, {}, json);
  await handleRelayHttp({}, { headers: { 'content-type': 'text/plain' }, method: 'POST' }, {}, json);
  assert.deepEqual(out, [[403, 'origin_forbidden'], [415, 'bad_content_type']]);
});
