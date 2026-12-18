import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import handler, { spamReason } from '../api/subscribe.js';

const realFetch = globalThis.fetch;
const realLog = console.log;
let calls, logs;

beforeEach(() => {
  calls = [];
  logs = [];
  process.env.AMOS_TOPIC_CAPTURE_URL = 'https://ingress.example/capture';
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200 }; };
  console.log = (...a) => logs.push(a.join(' '));
});
afterEach(() => { globalThis.fetch = realFetch; console.log = realLog; });

function run(body) {
  const res = { headers: {}, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  return handler({ method: 'POST', body }, res).then(() => res);
}
const base = () => ({
  kind: 'b2b_inquiry', email: 'a@example.com', topic: 'digiteekaart',
  source_site: 'funnel_digiteekaart', consentContact: true, website: '', form_ts: Date.now() - 10_000,
});

test('normal request is forwarded', async () => {
  const res = await run(base());
  assert.equal(calls.length, 1);
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
});

test('honeypot filled: not forwarded, same reply', async () => {
  const res = await run({ ...base(), website: 'http://x.example' });
  assert.equal(calls.length, 0);
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  assert.deepEqual(logs, ['subscribe: dropped reason=honeypot site=funnel_digiteekaart']);
});

test('too fast: not forwarded, same reply', async () => {
  const res = await run({ ...base(), form_ts: Date.now() - 500 });
  assert.equal(calls.length, 0);
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  assert.match(logs[0], /reason=too_fast/);
});

test('stale (over 24 h) and far-future ts: not forwarded', async () => {
  for (const ts of [Date.now() - 25 * 3600_000, Date.now() + 3600_000]) {
    const res = await run({ ...base(), form_ts: ts });
    assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  }
  assert.equal(calls.length, 0);
  assert.equal(logs.length, 2);
  assert.ok(logs.every((l) => /reason=stale/.test(l)));
});

test('missing or non-numeric form_ts: not forwarded', async () => {
  const a = base(); delete a.form_ts;
  for (const b of [a, { ...base(), form_ts: 'abc' }]) await run(b);
  assert.equal(calls.length, 0);
  assert.ok(logs.every((l) => /reason=no_ts/.test(l)));
});

test('log line carries no personal data', async () => {
  await run({ ...base(), website: 'x', email: 'secret.person@example.com', company_name: 'Acme Secret' });
  assert.doesNotMatch(logs.join('\n'), /secret|example\.com|Acme/i);
});

test('invalid email still gets 400 for real-looking requests', async () => {
  const res = await run({ ...base(), email: 'nope' });
  assert.equal(res.code, 400);
});

test('spamReason unit', () => {
  const now = 1_000_000_000_000;
  assert.equal(spamReason({ website: '', form_ts: now - 3000 }, now), null);
  assert.equal(spamReason({ website: '', form_ts: now - 2999 }, now), 'too_fast');
});
