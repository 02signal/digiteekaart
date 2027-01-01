import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const page = read('dist/index.html');
const code = read('src/pages/index.astro');

test('A request needs an explicit topic and no invented preliminary answers',()=>{
  for(const id of ['topic','hasRoadmap','fundingNeed']){
    const field=page.match(new RegExp('<select id="'+id+'"[^>]*>[\\s\\S]*?<\\/select>'))?.[0];
    assert.match(field,/^<select [^>]+>\s*<option value="">/);
    assert.doesNotMatch(field,/\bselected\b/);
    assert.equal(field.includes('required'),id==='topic');
  }
  assert.match(page,/Mul on muu küsimus/);
  assert.match(code,/if \(!currentForm.reportValidity\(\)\) return/);
});
test('Missing annual figures stay distinct from zero and are not posted to web analytics',()=>{
  assert.match(code,/revenueYear1 !== null && revenueYear2 !== null/);
  assert.match(code,/deMinimisUsed === null \? null/);
  assert.doesNotMatch(code,/average_revenue:/);
  assert.match(code,/averageRevenue: assessment.averageRevenue,/);
  assert.match(code,/recommended\(assessment\)/);
});
