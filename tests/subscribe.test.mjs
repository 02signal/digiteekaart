import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import handler, { spamReason } from '../api/subscribe.js';
const timing = readFileSync(new URL('../src/components/InquiryTiming.astro', import.meta.url), 'utf8')
  .split('<script is:inline>')[1].split('</script>')[0];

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
  const res = { headers: new Headers(), setHeader(k,v) { this.headers.set(k,v); }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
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
    runInNewContext(timing + script, {
      document: { querySelector: (selector) => selector === '#lead-form' ? form : {} },
      window: { location: {} }, emailHref: 'mailto:test@example.invalid',
      Date: { now: () => now },
      FormData: class { get(key) { return input[key] ?? null; } },
      fetch: async (url, opts) => {
        request = { url, body: JSON.parse(opts.body) };
        return { ok: true, status: 200, headers: new Headers({'x-form-time':String(now)}), json: async () => ({ ok: true }) };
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
  runInNewContext(timing + (page === 'index' ? ts.transpile(script, { target: ts.ScriptTarget.ES2022 }) : script), {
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
      return { ok: res.code === 200, status: res.code, headers: res.headers, json: async () => res.body };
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

test('server reports the same single sample for every POST without changing silent replies', async t => {
  const ms = 1796000000000;
  let ticks = 0;
  t.mock.method(Date, 'now', () => ms + ticks++);
  const valid = { ...base(), form_ts: ms - 3000, checkedAt: 1 };
  let first;
  for (const patch of [{}, { website: 'filled' }, { form_ts: undefined }, { form_ts: ms - 2999 }, { form_ts: ms + 360000 }]) {
    ticks = 0;
    const r = await run({ ...valid, ...patch });
    assert.equal(ticks, 1);
    assert.equal(r.headers.get('x-form-time'), String(ms));
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const result = [r.code, r.body, Object.fromEntries(r.headers)];
    first ??= result;
    assert.deepEqual(result, first);
  }
  assert.equal(calls.length, 1);
  const sent = JSON.parse(calls[0].init.body);
  for (const k of ['checkedAt', 'x-form-time', 'form_ts']) assert(!Object.hasOwn(sent, k));
  ticks = 0;
  const bad = await run('{');
  assert.equal(bad.code, 400);
  assert.equal(bad.headers.get('x-form-time'), String(ms));
});

function clockForm(t, page, offset, header, intercept, initialState = {}) {
  const epoch = 1796000000000;
  let now = epoch, resets = 0;
  t.mock.method(Date, 'now', () => now);
  const source = readFileSync(new URL(`../src/pages/${page}.astro`, import.meta.url), 'utf8');
  const handlers = {}, button = {}, status = {}, events = [], requests = [];
  const track = (name, data) => events.push({ name, data });
  const verify = { hidden:true };
  const next = { hidden:true, addEventListener(type, cb) { handlers[type] = cb; } };
  const history = { state:initialState, replaceState(state) { this.state = state; } };
  const window = { history, location: {}, performance: { now: () => now - epoch }, digiteekaartTrack: track };
  const fetch = async (url, opts) => {
    assert.equal(url, '/api/subscribe');
    const body = JSON.parse(opts.body);
    requests.push(body);
    if (intercept && requests.length === 1) return intercept(now);
    const res = await run(body);
    if (requests.length === 1 && header !== undefined) {
      if (header === null) res.headers.delete('x-form-time');
      else res.headers.set('x-form-time', header);
    }
    now += 720; // the wait starts after the reply, even with a slow request
    return { status:res.code, ok:res.code === 200, headers:res.headers, json:async () => res.body };
  };
  const clock = class extends Date { static now() { return now + offset; } };
  const script = source.match(/<script(?: is:inline define:vars=\{\{ emailHref \}\})?>([\s\S]*?)<\/script>/)[1];
  const fields = { company:'TEST', person:'TEST', email:'test@example.invalid', consent:'on', consentContact:'on', message:'ABC', task:'ABC' };
  class Form {
    dataset = {};
    getAttribute() { return null; }
    querySelector(q) {
      if (q === 'input[name="email"]') return { value:fields.email };
      if (q === '[data-check-receipt]') return verify;
      if (q === '[data-different-inquiry]') return next;
      return q === 'button[type="submit"]' ? button : q === '[data-form-note]' ? status : null;
    }
    querySelectorAll() { return []; }
    reportValidity() { return true; }
    reset() { resets++; }
    addEventListener(type, fn) { handlers[type] = fn; }
  }
  const form = new Form();
  runInNewContext(timing + (page === 'index' ? ts.transpile(script, { target: ts.ScriptTarget.ES2022 }) : script), {
    document: {
      querySelector: q => q === '#lead-form' ? form : q === '#form-status' ? status : null,
      querySelectorAll: q => q === '[data-site-lead-form]' ? [form] : [],
    },
    HTMLFormElement:Form, HTMLInputElement:class {}, HTMLElement:class {}, crypto:{},
    FormData:class { get(k) { return fields[k] ?? null; } },
    emailHref:'mailto:test@example.invalid', window, Date:clock, fetch,
  });
  const edit = text => { fields[page === 'index' ? 'message' : 'task'] = text; handlers.input(); };
  const toggle = () => { fields.consentFundingUpdates = 'on'; handlers.change(); };

  const email = value => { fields.email = value; handlers.input(); };
  return { button, status, events, requests, edit, toggle, email, verify, next, history, location:window.location,
    focus: () => handlers.focusin(), different: () => handlers.click(), get resets() { return resets; },
    advance: ms => { now += ms; }, press: () => handlers.submit({preventDefault(){}}),
    successes: () => events.filter(e => e.name === 'lead_form_submit').length };
}

for (const page of ['index', 'rte-tarkvara-liidestus']) {
  for (const [name, reply] of [
    ['lost connection', () => { throw new Error('test'); }],
    ['gateway error', () => new Response('error', { status: 502 })],
    ['ambiguous 503', () => new Response('error', { status: 503 })],
    ['invalid JSON', () => new Response('{')],
    ['unusable success', now => Response.json({ ok: "false" }, { headers:{'x-form-time':String(now)} })],
    ['no response body', () => new Response(null, {status:204})]
  ]) test(page + ' leaves ' + name + ' unresolved without opening email or repeating the request', async t => {
    const ui = clockForm(t, page, 0, undefined, reply);
    ui.advance(6000);
    await ui.press();
    assert.match(ui.status.textContent, /ei saanud kinnitada/);
    assert.deepEqual([ui.location.href,ui.button.disabled,ui.verify.hidden,ui.next.hidden], [undefined,true,false,true]);
    assert.deepEqual(Object.keys(ui.history.state), ['digiteekaartPending']);
    assert.equal(ui.history.state.digiteekaartPending, true);
    assert.equal(ui.events.at(-1).data.reason, 'receipt_unknown');
    ui.toggle();
    await ui.press();
    assert.deepEqual([ui.requests.length,ui.resets,ui.successes()], [1,0,0]);
    ui.edit('NEW');
    assert.equal(ui.verify.hidden,true);
    await ui.press();
    assert.deepEqual([ui.requests.length,ui.resets,ui.successes()], [2,1,1]);
    ui.edit('ABC');
    assert.equal(ui.button.disabled,true);
    assert.doesNotMatch(JSON.stringify(ui.events), /ABC|example|1796000|NEW/);
  });
  test(page + ' warns on return and requires a separate action before another question', async t => {
    const ui = clockForm(t, page, 0, undefined, null, { digiteekaartPending:true, scroll:42 });
    ui.advance(5000);
    await ui.press();
    assert.equal(ui.requests.length,0);
    assert.equal(ui.next.hidden,false);
    ui.different();
    assert.equal(ui.button.disabled,true);
    assert.match(ui.status.textContent,/muutke küsimust/);
    await ui.press();
    assert.equal(ui.requests.length,0);
    assert.equal(ui.history.state.scroll,42);
    assert.equal(ui.history.state.digiteekaartPending,true);
    ui.edit('NEW');
    await ui.press();
    assert.equal(ui.successes(),1);
    ui.edit('ABC');
    assert.equal(ui.button.disabled,true);
  });
  test(page + ' editing before confirming a different question keeps the first version on hold', async t => {
    const ui = clockForm(t,page,0,undefined,null,{ digiteekaartPending:true });
    ui.advance(5000);
    ui.focus();
    ui.edit('NEXT');
    ui.different();
    await ui.press();
    assert.equal(ui.successes(),1);
    ui.edit('ABC');
    await ui.press();
    assert.equal(ui.requests.length,1);
  });
  test(page + ' an empty form on return does not lock the first new question', async t => {
    const ui = clockForm(t,page,0,undefined,null,{ digiteekaartPending:true });
    ui.email('');
    ui.focus();
    ui.different();
    assert.equal(ui.history.state.digiteekaartPending,undefined);
    ui.email('test@example.invalid');
    ui.advance(5000);
    await ui.press();
    assert.equal(ui.successes(),1);
  });
  for (const [status,message,reason] of [
    [400,'Vigane päring.','invalid'], [429,'Liiga palju päringuid.','rate_limited'],
    [503,'Ühenduse võtmine on hetkel ajutiselt suletud.','unavailable']
  ]) test(page + ' known rejection ' + status + ' retains form, allows manual retry', async t => {
    const ui = clockForm(t,page,0,undefined,() => Response.json({message},{status}));
    ui.advance(6000);
    await ui.press();
    assert.equal(ui.events.at(-1).data.reason,reason);
    assert.deepEqual([ui.requests.length,ui.button.disabled,ui.resets,ui.location.href], [1,false,0,undefined]);
    assert.equal(ui.history.state.digiteekaartPending,undefined);
    await ui.press();
    assert.deepEqual([ui.requests.length,ui.resets,ui.successes()],[2,1,1]);
  });
  test(page + ' gives the customer one next step after sending', async t => {
    const ui = clockForm(t,page,0);
    ui.advance(6000);
    await ui.press();
    assert.deepEqual([ui.successes(),ui.resets,ui.requests.length],[1,1,1]);
    assert.match(ui.status.textContent, /ühe tööpäeva jooksul/);
    assert.match(ui.status.textContent, page === 'index' ? /kontrollitud vastuse/ : /30-minutilise/);
    assert.match(ui.status.textContent, /info@02signal\.ai.*päringu kuupäev/);
    assert.doesNotMatch(ui.status.textContent, /jõudis|salvestatud|test@example|ABC/);
    assert.equal(ui.location.href, undefined);
    assert.equal(ui.verify.hidden,true);
    ui.edit('NEW');
    assert.doesNotMatch(ui.status.textContent, /teele pandud/);
  });
  const changes = [['space in answer', ui => ui.edit('A BC')]];
  if (page === 'index') changes.push(['newsletter choice', ui => ui.toggle()]);
  for (const [label, change] of changes) test(page + ' preserves a pending edit to ' + label, async t => {
    const ui = clockForm(t,page,0,undefined,now => {
      change(ui);
      return Response.json({ok:true},{headers:{'x-form-time':String(now)}});
    });
    ui.advance(6000);
    await ui.press();
    assert.deepEqual([ui.successes(),ui.resets,ui.requests.length],[1,0,1]);
    assert.match(ui.status.textContent,/Muudatusi ei saadetud/);
    assert.match(ui.status.textContent,/ühe tööpäeva jooksul.*info@02signal\.ai/);
    assert.doesNotMatch(JSON.stringify([ui.events,ui.history.state,ui.status.textContent]),/A BC|ABC|test@example/);
    assert.equal(ui.requests[0].consentFundingUpdates ?? false,false);
    assert.equal(ui.location.href,undefined);
  });
  for (const edit of ['DIFFERENT', 'A BC']) test(page + ' keeps the first unresolved message visible after editing to ' + edit, async t => {
    const ui = clockForm(t,page,0,undefined,() => {
      ui.edit(edit);
      throw new Error('test');
    });
    ui.advance(6000);
    await ui.press();
    assert.deepEqual([ui.successes(),ui.resets,ui.requests.length],[0,0,1]);
    assert.match(ui.status.textContent,/ei saanud kinnitada.*Muudatusi ei saadetud.*info@02signal\.ai/);
    assert.deepEqual([ui.button.disabled,ui.verify.hidden],[edit === 'A BC',false]);
    assert.deepEqual(Object.keys(ui.history.state),['digiteekaartPending']);
    assert.doesNotMatch(JSON.stringify(ui.events),/A BC|ABC|DIFFERENT|test@example/);
    ui.edit('ABC');
    await ui.press();
    assert.deepEqual([ui.requests.length,ui.button.disabled,ui.verify.hidden], [1,true,false]);
  });
  test(page + ' never discards changes made while waiting for the receipt', async t => {
    const ui = clockForm(t,page,0,undefined,now => {
      ui.edit('NEXT');
      return Response.json({ok:true},{headers:{'x-form-time':String(now)}});
    });
    ui.advance(6000);
    await ui.press();
    assert.deepEqual([ui.successes(),ui.resets,ui.requests.length],[1,0,1]);
    assert.match(ui.status.textContent,/Vahepeal muudetud/);
  });
  for (const offset of [500, 4000, 360000, -86400000]) {
    test(page + ' clock offset ' + offset + ' requires another press after three seconds', async t => {
      const ui = clockForm(t, page, offset);
      ui.advance(3000);
      await ui.press();
      assert.equal(calls.length, 0);
      assert.equal(ui.resets, 0);
      assert.equal(ui.successes(), 0);
      assert.match(ui.status.textContent, /saatmata/);
      assert.equal(ui.events.at(-1).data.reason, offset < 0 ? 'stale' : 'time_retry');
      ui.advance(2999);
      await ui.press();
      assert.equal(ui.requests.length, 1);
      ui.advance(1);
      assert.equal(ui.requests.length, 1);
      await Promise.all([ui.press(), ui.press()]);
      assert.equal(ui.requests.length, 2);
      assert.equal(ui.requests[1].form_ts, 1796000003000);
      assert.deepEqual(ui.requests[1], { ...ui.requests[0], form_ts:1796000003000 });
      assert.equal(calls.length, 1);
      assert.equal(ui.resets, 1);
      assert.equal(ui.successes(), 1);
      assert.doesNotMatch(JSON.stringify(ui.events), /ABC|example|1796000/);
    });
  }

  test(page + ' blocks unresolved A again after B succeeds, even when email case changes', async t => {
    const ui = clockForm(t, page, 0, null);
    ui.advance(6000);
    await ui.press();
    assert.equal(ui.button.disabled, true);
    ui.edit('NEXT');
    await ui.press();
    assert.equal(ui.successes(), 1);
    ui.advance(5000);
    ui.edit('ABC');
    assert.equal(ui.button.disabled, true);
    await ui.press();
    ui.email('TEST@EXAMPLE.INVALID');
    assert.equal(ui.button.disabled, true);
    await ui.press();
    assert.equal(ui.requests.length, 2);
    assert.equal(calls.length, 2);
    assert.equal(ui.successes(), 1);
    assert.match(ui.status.textContent, /ei saanud kinnitada/);
    ui.email('different@example.invalid');
    assert.equal(ui.button.disabled, false);
    await ui.press();
    assert.equal(ui.successes(), 2);
  });

  for (const header of [null, '', 'not-a-number', '1e12', '0', '12345678901234', '1796090000000']) {
    test(page + ' ambiguous clock ' + JSON.stringify(header) + ' prevents duplicates but allows a different question', async t => {
      const ui = clockForm(t, page, 0, header);
      ui.advance(6000);
      await ui.press();
      assert.equal(calls.length, 1);
      assert.equal(ui.resets, 0);
      assert.match(ui.status.textContent, /ei saanud kinnitada/);
      assert.equal(ui.events.at(-1).data.reason, 'time_unknown');
      ui.advance(10000);
      ui.toggle();
      ui.edit(' A  BC ');
      assert.equal(ui.button.disabled, true);
      await ui.press();
      ui.edit('NEXT');
      assert.equal(ui.button.disabled, false);
      ui.edit('ABC');
      assert.equal(ui.button.disabled, true);
      await ui.press();
      assert.equal(ui.requests.length, 1);
      assert.equal(ui.successes(), 0);
      ui.edit('NEXT');
      await ui.press();
      assert.equal(calls.length, 2);
      assert.equal(ui.resets, 1);
      assert.equal(ui.successes(), 1);
      assert.match(JSON.parse(calls[1].init.body).request_summary, /NEXT/);
    });
  }
}
