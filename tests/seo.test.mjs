import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { SHARE_CARDS } from '../src/data/jagamispildid.mjs';

const DIST = new URL('../dist/', import.meta.url);
const opts = { skip: !existsSync(DIST) && 'dist/ missing - run npm run build first' };
const site = 'https://digiteekaart.ee';
const articles = new Set([
  '/avatud-toetused/',
  '/digitaliseerimise-teekaart/',
  '/musterteekaart/',
  '/naidisaruanne/',
  '/rte-tarkvara-liidestus/'
]);
const paths = Object.keys(SHARE_CARDS).sort();
const shareFile = path => 'og/' + (path.slice(1, -1).replaceAll('/', '-') || 'home') + '.png';
const read = file => readFileSync(new URL(file, DIST), 'utf8');
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

test('each page has its own canonical URL, Open Graph and Twitter card', opts, () => {
  const urls = [...read('sitemap-0.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1]);
  assert.deepEqual(urls.sort(), paths.map(path => site + path));
  for (const path of paths) {
    const head = read(path.slice(1) + 'index.html').split('</head>')[0];
    const url = site + path;
    const image = site + '/' + shareFile(path);
    const { title, description } = SHARE_CARDS[path];
    assert.match(head, /<html lang="et"/, path);
    assert.deepEqual([...head.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map(m => m[1]), [url], path);
    assert.doesNotMatch(head, /name="robots" content="[^"]*noindex/, path);
    const meta = key => {
      const attr = key.startsWith('og:') ? 'property' : 'name';
      const hits = [...head.matchAll(new RegExp(`<meta ${attr}="${key}" content="([^"]+)"`, 'g'))];
      assert.equal(hits.length, 1, `${path} ${key}`);
      return decode(hits[0][1]);
    };
    assert.equal(meta('og:url'), url);
    assert.equal(meta('og:locale'), 'et_EE');
    assert.equal(meta('og:site_name'), 'Digiteekaart.ee');
    assert.equal(meta('og:type'), articles.has(path) ? 'article' : 'website');
    assert.equal(meta('og:image:secure_url'), image);
    assert.equal(meta('og:image:type'), 'image/png');
    assert.equal(meta('og:image:width'), '1200');
    assert.equal(meta('og:image:height'), '630');
    assert.equal(meta('twitter:card'), 'summary_large_image');
    for (const platform of ['og', 'twitter']) {
      assert.equal(meta(platform + ':title'), title);
      assert.equal(meta(platform + ':description'), description);
      assert.equal(meta(platform + ':image'), image);
      const alt = title + (/[.!?]$/.test(title) ? ' ' : '. ') + description;
      assert.equal(meta(platform + ':image:alt'), alt, path);
    }
  }
});

test('each share image exists, is unique and is a 1200x630 PNG', opts, () => {
  const seen = new Set();
  // Keep image URLs from previously shared links working.
  for (const file of ['hero-digiteekaart.png', 'naidisaruande-eelvaade.svg']) {
    assert.ok(existsSync(new URL(file, DIST)), file);
  }
  for (const file of paths.map(shareFile)) {
    const b = readFileSync(new URL(file, DIST));
    assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', file);
    assert.equal(b.subarray(12, 16).toString(), 'IHDR', file);
    assert.equal(b.readUInt32BE(16), 1200, file);
    assert.equal(b.readUInt32BE(20), 630, file);
    assert.equal(b.subarray(-8, -4).toString(), 'IEND', file);
    const hash = createHash('sha256').update(b).digest('hex');
    assert.ok(!seen.has(hash), `Duplicate share image: ${file}`);
    seen.add(hash);
  }
});
