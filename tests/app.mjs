import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { validBarcode, productSummary, helperUrl, localDate } from '../food.js';

test('barcode check digits', () => {
  assert.ok(validBarcode('012345678905'));
  assert.ok(validBarcode('4006381333931'));
  assert.ok(!validBarcode('012345678900'));
  assert.ok(!validBarcode('abc'));
});

test('missing nutrition stays missing', () => {
  const p = productSummary({ product_name: 'A', nutriments: { 'energy-kcal_100g': 250, proteins_100g: 0 } });
  assert.deepEqual(p.lines, ['Calories: 250 kcal', 'Protein: 0 g', 'Carbs: not listed', 'Fat: not listed']);
});

test('only workers.dev helpers over https are accepted', () => {
  assert.equal(helperUrl(' https://a.b.workers.dev/x '), 'https://a.b.workers.dev');
  assert.equal(helperUrl('https://evil.example.com'), null);
  assert.equal(helperUrl('http://a.workers.dev'), null);
  assert.equal(localDate(new Date(2026, 0, 5)), '2026-01-05');
});

test('the offline list holds every app file', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  for (const f of readdirSync(new URL('..', import.meta.url)).filter((n) => /\.(js|css|html|webmanifest|png)$/.test(n) && n !== 'sw.js')) {
    assert.ok(sw.includes(`'${f}'`), f);
  }
});
