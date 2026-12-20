// Every <a href> in the built HTML that points to another of our domains must
// carry the cross-link tracking (UTM + partner_site_click + rel=noopener).
// Needs a built dist/ (npm run build); skipped otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const SELF = 'digiteekaart.ee';
const FAMILY = ['02ai.ee', 'teekaart.ee', 'digiteekaart.ee', 'digitaliseerimine.ee', 'automatiseerimine.ee', 'ettevotluskeskus.ee', '02signal.ai'];

function htmlFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? htmlFiles(p) : p.endsWith('.html') ? [p] : [];
  });
}
const isFamily = (host) => FAMILY.some((d) => host === d || host.endsWith('.' + d));

test('cross-domain links carry utm + partner_site_click + noopener', { skip: !fs.existsSync(DIST) && 'dist/ missing - run npm run build first' }, () => {
  let checked = 0;
  const bad = [];
  for (const file of htmlFiles(DIST)) {
    const html = fs.readFileSync(file, 'utf8');
    for (const m of html.matchAll(/<a\b[^>]*>/gs)) {
      const tag = m[0];
      const href = (tag.match(/\shref="([^"]*)"/) || [])[1];
      if (!href || !/^https?:\/\//.test(href)) continue;
      const url = new URL(href.replace(/&amp;/g, '&'));
      const host = url.hostname.replace(/^www\./, '');
      if (host === SELF || !isFamily(host)) continue;
      checked++;
      const where = `${path.relative(DIST, file)} -> ${href}`;
      const p = url.searchParams;
      if (p.get('utm_source') !== SELF) bad.push(`${where}: utm_source`);
      if (p.get('utm_medium') !== 'ristviide') bad.push(`${where}: utm_medium`);
      if (!p.get('utm_campaign')) bad.push(`${where}: utm_campaign`);
      if (!p.get('utm_content')) bad.push(`${where}: utm_content`);
      if (!/data-track-event="partner_site_click"/.test(tag)) bad.push(`${where}: data-track-event`);
      if (!/data-track-label="[^"]+"/.test(tag)) bad.push(`${where}: data-track-label`);
      if (!/\srel="[^"]*noopener/.test(tag)) bad.push(`${where}: rel noopener`);
    }
  }
  assert.ok(checked > 0, 'no cross-domain links found - test scans nothing');
  assert.deepEqual(bad, []);
});
