import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Form pages: phone is optional with one fixed label; a form left open over 24 h
// shows the server text, keeps the typed data and gets a fresh timestamp.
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

test('stale form: client shows server text, keeps data, refreshes timestamp', () => {
  for (const page of FORM_PAGES) {
    const src = read(page);
    assert.match(src, /let formLoadedAt = Date\.now\(\)/, page);
    assert.ok(src.includes('code === "form_stale"'), page);
    assert.ok(src.includes('Vorm oli liiga kaua lahti. Vajutage uuesti „Saada“, teie andmed on alles.'), page);
    const resets = src.match(/^\s+formLoadedAt = .*$/gm) ?? [];
    assert.ok(resets.length > 0, page);
    // Every refresh is older than the 3 s robot limit, so an immediate second press gets through.
    for (const line of resets) assert.match(line, /Date\.now\(\) - 4000;/, page);
  }
});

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
