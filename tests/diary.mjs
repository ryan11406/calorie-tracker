import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as d from '../diary.js';
import { seal, unseal, makeKey } from '../backup.js';

const food = (nutrients, servings = [{ label: 'serving', factor: 1 }], id = 'f') => ({ id, name: 'Oats', source: 'My food', nutrients, servings });
const entry = (f, qty = 1, extra = {}) => ({ ...d.makeEntry(f, 0, qty, '2026-12-21', 'Lunch'), ...extra });

test('totals flag nutrients that some food does not list', () => {
  const { sum, partial } = d.totals([entry(food({ kcal: 100, protein: 5 })), entry(food({ kcal: 50 }), 2)]);
  assert.equal(sum.kcal, 200);
  assert.equal(sum.protein, 5);
  assert.ok(partial.has('protein') && !partial.has('kcal'));
});

test('barcode products keep gaps and convert units', () => {
  const f = d.fromOpenFoodFacts('1', { product_name: 'A', serving_size: '2 bars (40 g)', serving_quantity: '40', nutriments: { 'energy-kcal_100g': 250, sodium_100g: 0.4, proteins_100g: '' } });
  assert.deepEqual(f.nutrients, { kcal: 250, sodium: 400 });
  assert.equal(d.entryNutrients(d.makeEntry(f, 0, 1, 'x', 'Lunch')).kcal, 100);
  assert.equal(Math.round(d.entryNutrients(d.makeEntry(f, 2, 1, 'x', 'Lunch')).kcal), 71);
});

test('recipes only list nutrients every ingredient has', () => {
  const r = d.recipeFood('r', 'Mix', [entry(food({ kcal: 100, fat: 1 })), entry(food({ kcal: 300 }))], 4);
  assert.deepEqual(r.nutrients, { kcal: 100 });
});

test('recents keep the last amount of each food, newest first', () => {
  const a = entry(food({ kcal: 1 }, undefined, 'a'), 1, { at: 1 });
  const b = entry(food({ kcal: 1 }, undefined, 'b'), 1, { at: 2 });
  const a2 = entry(food({ kcal: 1 }, undefined, 'a'), 3, { at: 3 });
  assert.deepEqual(d.recents([a, b, a2]).map((e) => [e.food.id, e.qty]), [['a', 3], ['b', 1]]);
});

test('targets never go under the floor or over 1% a week', () => {
  const small = d.targets({ sex: 'female', age: 40, heightIn: 60, weightLb: 110, activity: 1.2, rate: 1 });
  assert.equal(small.kcal, 1200);
  assert.ok(small.floored);
  const big = { sex: 'male', age: 30, heightIn: 72, weightLb: 250, activity: 1.55 };
  assert.equal(d.targets({ ...big, rate: 5 }).kcal, d.targets({ ...big, rate: 1 }).kcal);
  assert.equal(d.targets({ ...big, age: 15, rate: 0.5 }), null);
  assert.ok(d.targets({ sex: 'male', age: 30, heightIn: 72, weightLb: 130, activity: 1.2, rate: 1 }).underweight);
});

test('CSV leaves unknowns blank and defuses formulas', () => {
  const csv = d.toCsv([entry({ ...food({ kcal: 10 }), name: '=HYPERLINK("x")' })]);
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
  assert.match(csv, /,10,,/);
});

test('a backup restores exactly, and only with the right passphrase', async () => {
  const payload = { made: '2026-12-21', data: { entries: [entry(food({ kcal: 10 }))], foods: [food({ kcal: 10 })], meals: [] }, settings: { targets: { kcal: 2000 } } };
  const text = await seal(await makeKey('correct horse battery'), payload);
  assert.ok(!text.includes('Oats'));
  assert.deepEqual(await unseal(text, 'correct horse battery'), payload);
  await assert.rejects(unseal(text, 'wrong passphrase!'), /Wrong passphrase/);
  await assert.rejects(unseal('{}', 'x'), /not a Plate backup/);
});

test('amounts read naturally', () => {
  const f = food({ kcal: 1 }, [{ label: '1 cup', factor: 1 }, { label: 'g', factor: 0.01 }]);
  assert.deepEqual([[0, 1], [0, 1.25], [1, 150]].map(([unit, qty]) => d.amountText({ food: f, unit, qty })), ['1 cup', '1.25 × 1 cup', '150 g']);
});

const generic = JSON.parse(readFileSync(new URL('../data/generic.json', import.meta.url))).map(d.fromGeneric);

test('USDA foods load with sane values and portions', () => {
  assert.ok(generic.length > 5000);
  for (const f of generic) {
    assert.ok(f.nutrients.kcal >= 0 && f.nutrients.kcal <= 902, f.name);
    assert.ok(f.servings.every((s) => s.label && s.factor > 0), f.name);
  }
  const banana = generic.find((f) => f.name === 'Banana, raw');
  assert.equal(Math.round(d.entryNutrients(d.makeEntry(banana, 0, 1, 'x', 'Lunch')).kcal), Math.round(banana.nutrients.kcal * 1.26));
});

test('common searches put the plain food first', () => {
  for (const [q, want] of [['banana', /^Banana, raw/], ['peanut butter', /^Peanut butter$/], ['eggs', /^Egg/], ['milk', /^Milk/], ['egg', /^Egg(?!nog| roll)/]]) assert.match(d.search(generic, q)[0].name, want);
});

test('any food can be logged in grams once a serving is weighed', () => {
  const f = d.withGrams(food({ kcal: 200 }), 50);
  assert.equal(Math.round(d.entryNutrients(d.makeEntry(f, d.gramUnit(f), 75, 'x', 'Lunch')).kcal), 300);
  assert.equal(d.withGrams(f, 10), f);
  const r = d.recipeFood('r', 'Mix', [d.makeEntry(f, 0, 2, 'x', 'Lunch')], 4);
  assert.equal(Math.round(d.entryNutrients(d.makeEntry(r, d.gramUnit(r), 25, 'x', 'Lunch')).kcal), 100);
  assert.ok(generic.every((g) => d.gramUnit(g) >= 0));
});
