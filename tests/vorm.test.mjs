import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
const timing = readFileSync(new URL('../src/components/InquiryTiming.astro', import.meta.url), 'utf8')
  .split('<script is:inline>')[1].split('</script>')[0];

const read = (page) => readFileSync(new URL(`../src/pages/${page}.astro`, import.meta.url), 'utf8');
const FORM_PAGES = ["index", "rte-tarkvara-liidestus"];
const PHONE_PAGES = ["index", "rte-tarkvara-liidestus"];

test('phone field: optional, one fixed label, no nudging text', () => {
  for (const page of PHONE_PAGES) {
    const src = read(page);
    assert.ok(src.includes('<label for="phone">Telefon, ainult kui soovite kõnet</label>'), page);
    const input = src.match(/<input id="phone"[^>]*>/)[0];
    assert.doesNotMatch(input, /\brequired\b/, page);
    assert.doesNotMatch(src, /soovitame: vastame kiiremini|Telefon \(valikuline\)/, page);
  }
});

test('algusaja määrab ainult tegelik kellaaeg', () => {
  for (const page of FORM_PAGES) {
    const src = read(page);
    assert.match(src, /<InquiryTiming \/>/, page);
    assert.match(timing, /let formLoadedAt = Date\.now\(\);/, page);
    const resets = timing.match(/^\s+formLoadedAt = .*$/gm) ?? [];
    assert.ok(resets.length > 0, page);
    for (const line of resets) assert.equal(line.trim(), 'formLoadedAt = Date.now();', page);
    assert.match(timing, /start: serverStart \?\? formLoadedAt/, page);
    assert.match(src, /form_ts: request\.start,/, page);
  }
});

for (const page of FORM_PAGES) {
  const cases = ['server', 'brauser', 'kella muutus'];
  for (const mode of cases) test(page + ', ' + mode + ': aegunud päring vajab uut vajutust vähemalt 3 s hiljem', async () => {
    const loadedAt = 1700000000000;
    let now = loadedAt, submit, resets = 0;
    const posts = [], events = [], button = { disabled: false }, status = {};
    const fetch = async (url, opts) => {
      assert.equal(url, '/api/subscribe');
      posts.push(JSON.parse(opts.body));
      if (mode === 'server' && posts.length === 1) {
        now += 80; // The new interval starts when the expiry response arrives.
        return { status: 400, ok: false, json: async () => ({ code: 'form_stale', message: 'Old instruction' }) };
      }
      return { status: 200, ok: true, headers: new Headers({'x-form-time':String(now)}), json: async () => ({ ok: true }) };
    };
    const script = read(page).match(/<script(?: is:inline define:vars=\{\{ emailHref \}\})?>([\s\S]*?)<\/script>/)[1];
    const fields = { company: 'TEST', person: 'TEST', email: 'test@example.invalid', consent: 'on', consentContact: 'on' };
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
      window: { location: {}, digiteekaartTrack: name => events.push(name) },
      emailHref: 'mailto:test@example.invalid',
      Date: class extends Date { static now() { return now; } },
      FormData: class { get(k) { return fields[k] ?? null; } },
      fetch,
    });
    const press = () => submit({ preventDefault() {} });
    now += mode === 'server' ? 3500 : mode === 'kella muutus' ? -60000 : 21 * 60 * 60 * 1000;
    await press();
    const restartedAt = now, attempts = mode === 'server' ? 1 : 0;
    assert.match(status.textContent, /Vorm aegus.*saatmata.*kolm sekundit.*vajutage uuesti/);
    if (attempts) assert.equal(posts[0].form_ts, loadedAt);
    for (const elapsed of [0, 2999]) {
      now = restartedAt + elapsed;
      await press();
      assert.match(status.textContent, /saatmata.*vajutage uuesti/);
      assert.deepEqual([posts.length, resets, button.disabled], [attempts, 0, false]);
      assert.equal(events.filter(e => e === 'lead_form_submit_attempt').length, attempts);
      assert.ok(!events.includes('lead_form_submit'));
    }
    now = restartedAt + 3000;
    assert.equal(posts.length, attempts);
    await press();
    assert.equal(posts.length, attempts + 1);
    assert.equal(posts.at(-1).form_ts, restartedAt);
    assert.equal(events.filter(e => e === 'lead_form_submit').length, 1);
    assert.equal(resets, 1);
  });
}

for (const page of FORM_PAGES) {
  test(page + ': keep contact fields out of URLs before JavaScript handles submission', () => {
    const src = read(page);
    const form = src.match(/<form\b[^>]*data-site-lead-form[\s\S]*?<\/form>/)?.[0];
    assert.ok(form, 'the public contact form must exist');
    assert.match(form, /^<form\b[^>]*\bmethod="post"/i);
    assert.doesNotMatch(form, /\bformmethod\s*=/i);
    assert.match(form, /<button\b[^>]*type="submit"[^>]*\bdisabled\b[^>]*>/);
    assert.match(form, /data-form-email-option>\s*[^<]*<a href=\{emailHref\}/);
    assert.match(src, /const emailHref = "mailto:info@02signal\.ai\?subject=/);

    const handler = src.indexOf('addEventListener("submit"');
    const activate = src.lastIndexOf('submitButton.disabled = false');
    const hideLink = src.indexOf('querySelector("[data-form-email-option]")');
    assert.ok(handler > 0 && handler < activate && activate < hideLink);
    assert.match(src.slice(handler, activate), /event\.preventDefault\(\);[\s\S]*submitButton\.disabled/);
  });
}
