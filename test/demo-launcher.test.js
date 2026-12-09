'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyControl, runDemoLauncher } = require('../src/demo-launcher');

test('launcher recognizes only explicit consent and demo controls', () => {
  assert.equal(classifyControl("Yes, I’m over 18"), 'age');
  assert.equal(classifyControl('Rechazar todas las cookies'), 'reject-cookies');
  assert.equal(classifyControl('Only necessary cookies'), 'reject-cookies');
  assert.equal(classifyControl('Play for fun'), 'demo');
  for (const label of ['Play', 'Start', 'Continue', 'Spin', 'Buy Free Spins', 'I agree']) {
    assert.equal(classifyControl(label), undefined, label);
  }
});

test('launcher clears approved gates, then hands off at loading', async () => {
  const observations = [
    { controls: [{ kind: 'age' }] },
    { controls: [{ kind: 'reject-cookies' }, { kind: 'accept-cookies' }] },
    { controls: [{ kind: 'demo' }] },
    { controls: [], loading: true }
  ];
  const clicks = [];
  const result = await runDemoLauncher({
    inspect: async () => observations.shift(), click: async control => { clicks.push(control.kind); },
    pause: async () => {}, ageConfirmed: true
  });
  assert.deepEqual(result, { status: 'loading', steps: ['age', 'reject-cookies', 'demo'] });
  assert.deepEqual(clicks, result.steps);
});

test('launcher stops on unapproved age, opt-in consent, and challenges', async () => {
  for (const [observation, status] of [
    [{ controls: [{ kind: 'age' }], loading: true }, 'age_confirmation_required'],
    [{ controls: [{ kind: 'accept-cookies' }] }, 'cookie_choice_required'],
    [{ blocked: true, controls: [{ kind: 'demo' }] }, 'external_block'],
    [{ controls: [{ kind: 'demo' }, { kind: 'demo' }] }, 'ambiguous_control']
  ]) {
    const result = await runDemoLauncher({
      inspect: async () => observation, click: async () => assert.fail('unexpected click')
    });
    assert.equal(result.status, status);
    assert.deepEqual(result.steps, []);
  }
});

test('a persistent gate is clicked once and remains visible in the result', async () => {
  let clicks = 0;
  const result = await runDemoLauncher({
    inspect: async () => ({ controls: [{ kind: 'demo' }] }),
    click: async () => { clicks++; }, pause: async () => {}, attempts: 3
  });
  assert.equal(clicks, 1);
  assert.equal(result.status, 'waiting_for_demo');
});
