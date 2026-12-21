// Analytics policy: only cookieless Umami. No Google Tag Manager / GA4 anywhere.
// dist/ checks need a built site (npm run build); the source checks always run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const built = fs.existsSync(DIST);

function walk(dir, ext, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, ext, out);
    else if (p.endsWith(ext)) out.push(p);
  }
  return out;
}

test('Analytics component loads only Umami', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'Analytics.astro'), 'utf8');
  assert.ok(!/googletagmanager|PUBLIC_GA_MEASUREMENT_ID|function gtag\(|umamiOnly/.test(src), 'GA4 code found');
  assert.ok(!/G-[A-Z0-9]{6,}/.test(src), 'measurement id found');
  assert.match(src, /PUBLIC_UMAMI_WEBSITE_ID/);
  assert.match(src, /\/script\.js/);
});

test('built pages contain no Google Tag Manager or GA4 id', { skip: !built && 'dist/ missing - run npm run build first' }, () => {
  const files = walk(DIST, '.html');
  assert.ok(files.length > 0);
  for (const f of files) {
    const html = fs.readFileSync(f, 'utf8');
    assert.ok(!html.includes('googletagmanager'), `googletagmanager in ${f}`);
    assert.ok(!/G-[A-Z0-9]{6,}/.test(html), `GA measurement id pattern in ${f}`);
  }
});

test('every page with analytics carries the Umami script', { skip: (!built && 'dist/ missing - run npm run build first') || (!process.env.PUBLIC_UMAMI_WEBSITE_ID && 'no Umami id at build') }, () => {
  for (const f of walk(DIST, '.html')) {
    const html = fs.readFileSync(f, 'utf8');
    if (!html.includes('href="/llms.txt"')) continue; // emitted by Analytics component
    assert.match(html, /data-website-id=/, `Umami script missing in ${f}`);
  }
});
