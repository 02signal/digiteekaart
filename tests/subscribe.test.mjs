import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import handler, { spamReason } from '../api/subscribe.js';

const realFetch = globalThis.fetch;
const realLog = console.log;
let calls, logs;

beforeEach(() => {
  // Vercel's build env carries the real secret; tests must not inherit it
  // (withSecret sets it explicitly where needed).
  delete process.env.TURNSTILE_SECRET_KEY;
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

test('form open over 24 h: visible 400, not forwarded, no personal data in log', async () => {
  const res = await run({ ...base(), email: 'secret.person@example.com', form_ts: Date.now() - 25 * 3600_000 });
  assert.equal(calls.length, 0);
  assert.equal(res.code, 400);
  assert.deepEqual(res.body, {
    code: 'form_stale',
    message: 'Vorm oli liiga kaua lahti. Vajutage uuesti „Saada“, teie andmed on alles.',
  });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /reason=stale_visible/);
  assert.doesNotMatch(logs[0], /secret|example\.com/i);
});

test('form_ts in the future (visitor clock far ahead): still a silent drop', async () => {
  const res = await run({ ...base(), form_ts: Date.now() + 3600_000 });
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  assert.equal(calls.length, 0);
  assert.match(logs[0], /reason=stale/);
});

test('second press after a stale reply works (fresh timestamp)', async () => {
  const first = await run({ ...base(), form_ts: Date.now() - 25 * 3600_000 });
  assert.equal(first.code, 400);
  const second = await run({ ...base(), form_ts: Date.now() - 10_000 });
  assert.deepEqual([second.code, second.body], [200, { ok: true }]);
  assert.equal(calls.length, 1);
});

test('honeypot and under-3-seconds rules stay silent drops', async () => {
  for (const b of [{ ...base(), website: 'x' }, { ...base(), form_ts: Date.now() - 500 }]) {
    const res = await run(b);
    assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  }
  assert.equal(calls.length, 0);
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

// --- Cloudflare Turnstile ---
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
function mockFetch(siteverify) {
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    if (url === SITEVERIFY) return siteverify();
    return { ok: true, status: 200 };
  };
}
const verifyCalls = () => calls.filter((c) => c.url === SITEVERIFY);
const withSecret = async (fn) => {
  process.env.TURNSTILE_SECRET_KEY = 'test-secret';
  try { await fn(); } finally { delete process.env.TURNSTILE_SECRET_KEY; }
};

test('turnstile: no secret -> passes through, siteverify not called', async () => {
  delete process.env.TURNSTILE_SECRET_KEY;
  const res = await run(base());
  assert.equal(verifyCalls().length, 0);
  assert.equal(calls.length, 1);
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
});

test('turnstile: secret + missing token -> visible 400 (never silent drop), no forward', () => withSecret(async () => {
  mockFetch(() => { throw new Error('must not be called'); });
  const res = await run(base());
  assert.equal(calls.length, 0);
  assert.equal(res.code, 400);
  assert.notEqual(res.body.ok, true);
  assert.match(res.body.message, /Robotikontroll ei laadinud/);
  assert.deepEqual(logs, ['subscribe: rejected reason=turnstile_missing site=funnel_digiteekaart']);
}));

test('turnstile: siteverify success -> forwarded', () => withSecret(async () => {
  mockFetch(async () => ({ ok: true, json: async () => ({ success: true }) }));
  const res = await run({ ...base(), cf_turnstile_response: 'tok' });
  assert.equal(verifyCalls().length, 1);
  const sent = new URLSearchParams(verifyCalls()[0].init.body);
  assert.equal(sent.get('secret'), 'test-secret');
  assert.equal(sent.get('response'), 'tok');
  assert.equal(calls.length, 2); // siteverify + ingress
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  assert.deepEqual(logs, []);
}));

test('turnstile: invalid-input-response -> phase 1: forwarded (no drop), codes logged', () => withSecret(async () => {
  mockFetch(async () => ({ ok: true, json: async () => ({ success: false, 'error-codes': ['invalid-input-response'] }) }));
  const res = await run({ ...base(), cf_turnstile_response: 'bad' });
  assert.equal(calls.length, 2); // siteverify + ingress
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  assert.deepEqual(logs, ['subscribe: turnstile error-codes=invalid-input-response', 'subscribe: turnstile=unverified site=funnel_digiteekaart']);
}));

test('turnstile: timeout-or-duplicate -> forwarded (may be a real person)', () => withSecret(async () => {
  mockFetch(async () => ({ ok: true, json: async () => ({ success: false, 'error-codes': ['timeout-or-duplicate'] }) }));
  const res = await run({ ...base(), cf_turnstile_response: 'old' });
  assert.equal(calls.length, 2);
  assert.deepEqual(logs, ['subscribe: turnstile error-codes=timeout-or-duplicate', 'subscribe: turnstile=unverified site=funnel_digiteekaart']);
}));

test('turnstile: invalid-input-secret (our config) -> fail open, forwarded', () => withSecret(async () => {
  mockFetch(async () => ({ ok: true, json: async () => ({ success: false, 'error-codes': ['invalid-input-secret'] }) }));
  const res = await run({ ...base(), cf_turnstile_response: 'tok' });
  assert.equal(calls.length, 2); // siteverify + ingress
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  assert.deepEqual(logs, ['subscribe: turnstile error-codes=invalid-input-secret', 'subscribe: turnstile=unverified site=funnel_digiteekaart']);
}));

test('turnstile: success=false without error-codes -> fail open', () => withSecret(async () => {
  mockFetch(async () => ({ ok: true, json: async () => ({ success: false }) }));
  const res = await run({ ...base(), cf_turnstile_response: 'tok' });
  assert.equal(calls.length, 2);
  assert.deepEqual(logs, ['subscribe: turnstile error-codes=none', 'subscribe: turnstile=unverified site=funnel_digiteekaart']);
}));

test('turnstile: secret with surrounding whitespace is trimmed', async () => {
  process.env.TURNSTILE_SECRET_KEY = '  test-secret\n';
  try {
    mockFetch(async () => ({ ok: true, json: async () => ({ success: true }) }));
    await run({ ...base(), cf_turnstile_response: 'tok' });
    assert.equal(new URLSearchParams(verifyCalls()[0].init.body).get('secret'), 'test-secret');
  } finally { delete process.env.TURNSTILE_SECRET_KEY; }
});

test('turnstile: fetch throws -> fail open, logged as unverified', () => withSecret(async () => {
  mockFetch(() => { throw new Error('network down'); });
  const res = await run({ ...base(), cf_turnstile_response: 'tok' });
  assert.equal(calls.length, 2); // siteverify attempt + ingress
  assert.deepEqual([res.code, res.body], [200, { ok: true }]);
  assert.deepEqual(logs, ['subscribe: turnstile=unverified site=funnel_digiteekaart']);
}));

test('turnstile: honeypot is checked first (no siteverify call)', () => withSecret(async () => {
  mockFetch(() => { throw new Error('must not be called'); });
  await run({ ...base(), website: 'x', cf_turnstile_response: 'tok' });
  assert.equal(calls.length, 0);
  assert.match(logs[0], /reason=honeypot/);
}));

test('liidestuse vorm edastab kontaktinõusoleku ainult märgitud ruudu korral', async () => {
  const page = readFileSync(new URL('../src/pages/rte-tarkvara-liidestus.astro', import.meta.url), 'utf8');
  assert.match(page, /<input[^>]*type="checkbox"[^>]*name="consent"[^>]*required/);
  const script = page.match(/<script is:inline define:vars=\{\{ emailHref \}\}>([\s\S]*?)<\/script>/)[1];
  for (const checked of [true, false]) {
    const input = { company: 'TEST', email: 'test@example.invalid', consent: checked ? 'on' : null };
    const button = { disabled: true, setAttribute() {} };
    let submit, request;
    let now = Date.now() - 10_000;
    const form = {
      getAttribute() { return null; }, querySelector() { return button; }, reset() {},
      addEventListener(type, fn) { if (type === 'submit') submit = fn; },
    };
    runInNewContext(script, {
      document: { querySelector: (selector) => selector === '#lead-form' ? form : {} },
      window: { location: {} }, emailHref: 'mailto:test@example.invalid',
      Date: { now: () => now },
      FormData: class { get(key) { return input[key] ?? null; } },
      fetch: async (url, opts) => {
        request = { url, body: JSON.parse(opts.body) };
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      },
    });
    now += 3000;
    await submit({ preventDefault() {} });
    assert.equal(request.url, '/api/subscribe');
    assert.equal(request.body.consentContact, checked);
    const before = calls.length;
    const res = await run(request.body);
    assert.equal(res.code, checked ? 200 : 400);
    assert.equal(calls.length - before, checked ? 1 : 0);
    if (checked) {
      const sent = JSON.parse(calls.at(-1).init.body);
      assert.equal(sent.kind, 'b2b_inquiry');
      assert.equal(sent.consent_purpose, undefined);
      assert.equal(sent.consent_purpose_secondary, undefined);
    }
  }
});

for (const [page, key, values, prefix, suffix] of [
  ['index', 'message', { person: 'TEST', topic: 'Soovin teada, mis infot on vaja', consentContact: 'on' },
    'Nimi: TEST · Teema: Soovin teada, mis infot on vaja · Sõnum: ', ''],
  ['rte-tarkvara-liidestus', 'task', { role: 'R'.repeat(80), systems: 'S'.repeat(120), consent: 'on' },
    `Liidestus kindla hinnaga · Roll: ${'R'.repeat(80)} · Süsteemid: ${'S'.repeat(120)} · Töö: `,
    ' · Leht: rte-tarkvara-liidestus · Kampaania: katse'],
]) test(page + ': enne 3 s ei saada, 601 märki jääb vormi, parandatud 600 jõuab tervelt ühe korra edasi', async () => {
  const source = readFileSync(new URL(`../src/pages/${page}.astro`, import.meta.url), 'utf8');
  const script = source.match(/<script(?: is:inline define:vars=\{\{ emailHref \}\})?>([\s\S]*?)<\/script>/)[1];
  const corrected = 'õ'.repeat(600 - prefix.length - suffix.length - 4) + 'LÕPP';
  const fields = { company: 'TEST', email: 'test@example.invalid', ...values, [key]: corrected };
  const button = {}, status = {}, posts = [], events = [];
  const loadedAt = Date.now() - 10_000;
  let now = loadedAt;
  let submit, resets = 0;
  class Form {
    dataset = {};
    getAttribute() { return null; }
    querySelector(q) { return q === 'button[type="submit"]' ? button : q === '[data-form-note]' ? status : null; }
    querySelectorAll() { return []; }
    reportValidity() { return true; }
    reset() { resets++; }
    addEventListener(type, fn) { if (type === 'submit') submit = fn; }
  }
  const form = new Form();
  runInNewContext(page === 'index' ? ts.transpile(script, { target: ts.ScriptTarget.ES2022 }) : script, {
    document: {
      querySelector: q => q === '#lead-form' ? form : q === '#form-status' ? status : null,
      querySelectorAll: q => q === '[data-site-lead-form]' ? [form] : [],
    },
    HTMLFormElement: Form, HTMLInputElement: class {}, HTMLElement: class {}, crypto: {},
    window: { location: {}, digiteekaartTrack: name => events.push(name), digiteekaartGetAttribution: () => ({ utm_campaign: 'katse' }) },
    emailHref: 'mailto:test@example.invalid',
    Date: class extends Date { static now() { return now; } },
    FormData: class { get(k) { return fields[k] ?? null; } },
    fetch: async (url, opts) => {
      const body = JSON.parse(opts.body);
      posts.push({ url, body });
      const res = await run(body);
      return { ok: res.code === 200, status: res.code, json: async () => res.body };
    },
  });
  const send = () => submit({ preventDefault() {} });
  for (const ms of [0, 2999]) {
    now = loadedAt + ms;
    await send();
    assert.match(status.textContent, /saatmata.*vajutage uuesti/);
    assert.deepEqual([posts.length, calls.length, resets, button.disabled], [0, 0, 0, false]);
    assert.deepEqual(events.filter(e => e.startsWith('lead_form_submit')), []);
  }
  now = loadedAt + 3000;
  fields[key] = corrected + '!';
  await send();
  assert.match(status.textContent, /vähemalt 1 märgi võrra/);
  assert.deepEqual([posts.length, calls.length, resets, button.disabled], [0, 0, 0, false]);
  fields[key] = corrected;
  await Promise.all([send(), send()]);
  assert.deepEqual([posts.length, calls.length, resets], [1, 1, 1]);
  assert.equal(posts[0].url, '/api/subscribe');
  assert.equal(posts[0].body.form_ts, loadedAt);
  assert.deepEqual(events.filter(e => e.startsWith('lead_form_submit')), ['lead_form_submit_attempt', 'lead_form_submit']);
  assert.equal(posts[0].body.consentContact, true);
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.interest_topic, 'digiteekaart');
  assert.equal(sent.request_summary, prefix + corrected + suffix);
  assert.equal(sent.consent_purpose, undefined);
  assert.equal(sent.consent_purpose_secondary, undefined);
});
