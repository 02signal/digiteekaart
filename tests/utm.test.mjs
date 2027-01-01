import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const brand = 'digiteekaart';
const url = 'https://digiteekaart.ee/';
const compiled = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const code = [...compiled.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
  .map(m => m[1]).find(s => s.includes(brand + 'GetAttribution'));
const valid = 'utm_source=linkedin&utm_medium=paid_social&utm_campaign=juht_a&utm_content=a';
function load(search = '') {
  const handlers = {}, events = [], accesses = [];
  class Anchor {
    constructor(href) {this.href = href; this.pathname = new URL(href).pathname;}
    closest() {return this;}
    getAttribute(k) {return ({'data-track-event':'partner_site_click','data-track-label':'board'})[k] || '';}
  }
  const location = new URL(url + search);
  const window = {location,dispatchEvent(){},umami:{track(name,p){events.push({name,...p})}}};
  const ctx = {window, Element:Anchor, HTMLAnchorElement:Anchor, URL,URLSearchParams, CustomEvent,
    document:{body:null,referrer:'https://example.invalid/PROOVREF?k=PROOVREF',title:'Test',
      addEventListener(name,fn){handlers[name]=fn;}}};
  for (const scope of [window,ctx]) for (const k of ['sessionStorage','localStorage']) {
    Object.defineProperty(scope,k,{get(){accesses.push(k);throw Error('Storage');}});
  }
  runInNewContext(code,ctx);
  const filter = window[brand+'BeforeSend'];
  const packet = filter('event',{url:location.href,referrer:ctx.document.referrer});
  return {events,packet,accesses,filter,source:window[brand+'GetAttribution'],last:window[brand+'GetLastCta'],
    click:href=>handlers.click({target:new Anchor(href)})};
}

test('campaign contact comes only from this page, with no tracking storage or full click identifiers', () => {
  const a=load('?'+valid+'&gclid=PROOVG&li_fat_id=PROOVL&utm_term=PROOVT&extra=PROOVE#PROOVHASH');
  assert.equal(a.packet.url,url+'?'+valid);
  assert.equal(a.packet.referrer,'https://example.invalid/');
  assert.equal(a.source().utm_campaign,'juht_a');
  assert.equal(a.source().landingPath,'/');
  a.click('https://www.ettevotluskeskus.ee/koolitused/?id=PROOV#PROOV');
  assert.equal(a.events[0].target_brand,'evk');
  assert.equal(a.events[0].utm_content,'a');
  assert.equal(a.events[0].brand,brand);
  assert.equal(a.last().cta_href,'https://www.ettevotluskeskus.ee/koolitused/');
  assert.doesNotMatch(JSON.stringify([a.packet,a.source(),a.last(),a.events]),/PROOV/);
  const b=load('?utm_source=email');
  assert.equal(b.source().utm_campaign,undefined);
  assert.equal(b.source().utm_source,'email');
  assert.equal(b.last().cta_label,undefined);
  assert.deepEqual([...a.accesses,...b.accesses],[]);
});

test('reject ambiguous tags and private link destinations, preserve relative paths', () => {
  for (const extra of ['&utm_content=b','&utm_source=mail','&utm_campaign=x','&utm_term=x&utm_content=mail%40test.invalid']) {
    const p=load('?'+valid+extra);
    assert.equal(p.packet.url,url);
    assert.equal(p.source().utm_source,undefined);
  }
  for(const candidate of ['test%40example.invalid','a%20b','X'.repeat(61)]) {
    const p=load('?utm_source=mail&utm_campaign='+candidate);
    assert.equal(p.packet.url,url);
    assert.equal(p.source().utm_campaign,undefined);
  }
  const page=load();
  page.click('mailto:PROOV@example.invalid?body=PROOV');
  assert.equal(page.last().cta_href,'');
  assert.doesNotMatch(JSON.stringify(page.events),/PROOV/);
  assert.equal(page.filter('event',{url:'/abc/?a=b#c'}).url,'/abc/');
  if (process.env.PUBLIC_UMAMI_WEBSITE_ID) {
    const tag=compiled.match(/<script[^>]*data-website-id=[^>]+>/)?.[0];
    assert.ok(tag?.includes('data-before-send="'+brand+'BeforeSend"'));
    assert.ok(compiled.indexOf(brand+'BeforeSend =')<compiled.indexOf(tag));
  }
});
