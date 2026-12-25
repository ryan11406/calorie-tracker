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

const person = { sex: 'male', age: 35, heightIn: 70, weightLb: 190, goalLb: 170, rateLb: 1, activity: 0.2, addBurned: true };

test('burn matches the worked example in Cronometer’s help', () => {
  // Resting 1394, sedentary, one hour ride of 500: baseline 279 becomes 261, 482 above baseline, target 2155.
  const p = { ...person, age: (10 * 190 * 0.45359237 + 6.25 * 70 * 2.54 + 5 - 1394) / 5, goalLb: 190 };
  const e = d.energy(p, { active: null, workouts: [{ name: 'Ride', minutes: 60, kcal: 500 }] });
  assert.deepEqual([e.bmr, e.baseline, e.adjusted, e.total].map(Math.round), [1394, 279, 261, 2155]);
  assert.ok(Math.abs(e.above - 482.5) < 1);
});

test('tracker movement replaces baseline before it adds anything', () => {
  const { baseline } = d.energy(person);
  const part = d.energy(person, { active: 100, workouts: [] });
  assert.equal(part.above, 0);
  assert.ok(Math.abs(part.adjusted - (baseline - 100)) < 1e-6);
  const full = d.energy(person, { active: baseline + 250, workouts: [] });
  assert.equal(full.adjusted, 0);
  assert.ok(Math.abs(full.above - 250) < 1e-6);
  // A workout is already inside the active total, so it isn't added twice.
  const mixed = d.energy(person, { active: 600, workouts: [{ minutes: 40, kcal: 400 }] });
  assert.equal(mixed.tracker + mixed.exercise, 600);
});

test('a pound a week is a 500 calorie deficit, with floor and speed limits', () => {
  const p = d.plan(person);
  assert.equal(Math.round(p.maintain - p.targets.kcal), 500);
  assert.equal(Math.round(p.weeks), 20);
  assert.equal(d.plan({ ...person, goalLb: 190 }).change, 0);
  const small = d.plan({ ...person, sex: 'female', heightIn: 62, weightLb: 130, goalLb: 115, rateLb: 2 });
  assert.ok(small.floored && small.slowed && small.targets.kcal === 1200);
  assert.match(d.plan({ ...person, goalLb: 100 }).error, /underweight/);
  assert.ok(d.plan({ ...person, age: 15 }).error);
});

test('the day target grows only with burn above baseline, and only when switched on', () => {
  const t = { ...d.plan(person).targets, auto: true };
  assert.equal(d.dayTargets(t, person, { active: 100, workouts: [] }).kcal, t.kcal);
  const { baseline } = d.energy(person);
  const up = d.dayTargets(t, person, { active: baseline + 300, workouts: [] });
  assert.ok(Math.abs(up.kcal - t.kcal - 300) <= 1);
  assert.ok(up.protein > t.protein);
  assert.equal(d.dayTargets(t, { ...person, addBurned: false }, { active: 2000, workouts: [] }), t);
});

test('a backup from before calories burned still restores', async () => {
  const text = await seal(await makeKey('correct horse battery'), { made: '2026-12-21', data: { entries: [], foods: [], meals: [] }, settings: {} });
  assert.deepEqual((await unseal(text, 'correct horse battery')).data.burns, []);
});

test('CSV leaves unknowns blank and defuses formulas', () => {
  const csv = d.toCsv([entry({ ...food({ kcal: 10 }), name: '=HYPERLINK("x")' })]);
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
  assert.match(csv, /,10,,/);
});

test('a backup restores exactly, and only with the right passphrase', async () => {
  const payload = { made: '2026-12-21', data: { entries: [entry(food({ kcal: 10 }))], foods: [food({ kcal: 10 })], meals: [], burns: [], weights: [], body: [] }, settings: { targets: { kcal: 2000 } } };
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

const fsFood = { food_id: '77', brand_name: 'TEST', food_name: 'Bowl', servings: { serving: [
  { serving_id: '5', serving_description: '1 bowl', metric_serving_amount: '400.000', metric_serving_unit: 'g', measurement_description: 'bowl', calories: '800', protein: '40', sodium: '1200' },
  { serving_id: '6', serving_description: '1/2 bowl', metric_serving_amount: '200.000', metric_serving_unit: 'g', measurement_description: 'half', calories: '400' },
  { serving_id: '7', serving_description: '100 g', metric_serving_amount: '100.000', metric_serving_unit: 'g', measurement_description: 'g', calories: '200' }] } };

test('FatSecret foods get grams, and missing nutrients stay missing', () => {
  const f = d.fromFatSecret(fsFood);
  assert.deepEqual(f.servings.map((s) => s.label), ['1 bowl', '1/2 bowl', 'g', 'oz']);
  assert.equal(Math.round(d.entryNutrients(d.makeEntry(f, 2, 100, 'x', 'Lunch')).kcal), 200);
  assert.deepEqual(f.nutrients, { kcal: 800, protein: 40, sodium: 1200 });
  const single = d.fromFatSecret({ food_id: '1', food_name: 'A', servings: { serving: { serving_id: '1', serving_description: '1 taco', calories: '190' } } });
  assert.deepEqual(single.servings.map((s) => s.label), ['1 taco']);
});

test('only the ID, your words and your amount of a FatSecret food are saved', () => {
  const f = { ...d.fromFatSecret(fsFood), typed: 'my bowl' };
  // Fixed ID and time: a real one can contain 800 by chance.
  const e = d.makeEntry(f, 1, 2, '2026-12-21', 'Lunch', 'id', 1);
  const saved = JSON.stringify(d.stripItem(e));
  for (const secret of ['TEST', 'Bowl', '1/2 bowl', '800', 'kcal', 'nutrients']) assert.ok(!saved.includes(secret), secret);
  const stub = JSON.parse(saved);
  const back = d.fillItem(stub, new Map([[f.id, d.fromFatSecret(fsFood)]]));
  assert.equal(d.entryNutrients(back).kcal, 800);
  // Offline: shown by your own words, flagged as unknown, and saved again without losing the serving.
  const waiting = d.fillItem(stub, new Map());
  assert.equal(waiting.food.name, 'my bowl');
  assert.ok(d.totals([waiting]).partial.has('kcal'));
  assert.equal(d.stripItem(waiting).serving, '6');
  // Any other food is saved whole.
  const plain = d.makeEntry(food({ kcal: 1 }), 0, 1, 'x', 'Lunch');
  assert.equal(d.stripItem(plain), plain);
});

test('chains match however the brand is written', () => {
  assert.ok(d.sameChain('In-N-Out Burger', 'In-N-Out') && d.sameChain('Chipotle Mexican Grill', 'Chipotle') && d.sameChain('Pokeworks', 'Poke Works'));
  assert.ok(!d.sameChain('Subway', 'KFC') && !d.sameChain('', 'KFC') && !d.sameChain('KFC', ''));
  assert.doesNotMatch(d.search(generic, 'chicken').slice(0, 6).map((f) => f.name).join(), /feet|skin/i);
});

test('one ranking mixes every source by how well it fits', () => {
  const order = (q, list) => [...list].sort((a, b) => d.relevance(q, b) - d.relevance(q, a)).map((x) => [x.brand, x.name].filter(Boolean).join(' '));
  assert.deepEqual(order('chicken breast', [{ name: 'Chicken breast, stewed, skin eaten' }, { name: 'Chicken Breast' }, { name: 'Chicken Breast', brand: 'Valbest' }, { name: 'Skinless Chicken Breast' }]),
    ['Chicken Breast', 'Valbest Chicken Breast', 'Chicken breast, stewed, skin eaten', 'Skinless Chicken Breast']);
  assert.deepEqual(order('chipotle chicken', [{ name: 'Cheese', brand: 'Chipotle Mexican Grill' }, { name: 'Chicken Breast' }, { name: 'Chicken', brand: 'Chipotle Mexican Grill' }, { name: 'Chicken Burrito', brand: 'Chipotle Mexican Grill' }]).slice(0, 2),
    ['Chipotle Mexican Grill Chicken', 'Chipotle Mexican Grill Chicken Burrito']);
});

test('grocery brands are not restaurants', () => {
  for (const b of ['Chipotle Mexican Grill', 'McDonald\'s', 'In-N-Out Burger', 'Pokeworks', 'The Cheesecake Factory', 'Whataburger']) assert.ok(d.isRestaurant(b), b);
  for (const b of ['Valbest', 'Tyson', 'Kirkland Signature', 'Perdue', '']) assert.ok(!d.isRestaurant(b), b);
  assert.ok(d.isRestaurant('Joe\'s Tacos', ['joes tacos']));
  assert.deepEqual(d.chainsLike('taco b'), ['Taco Bell']);
});

test('targets follow the weight trend, and keep what you set yourself', () => {
  const today = '2026-12-23';
  const at = (lb, id = today) => [{ id, lb, from: 'google' }];
  const auto = { ...d.plan(person).targets, auto: true };
  const r = d.followWeight({ profile: person, targets: auto, weights: at(180) }, today);
  assert.deepEqual(r.targets, { ...d.plan({ ...person, weightLb: 180 }).targets, auto: true });
  assert.ok(r.moved < 0 && !r.reached && r.profile.weightLb === 180);
  assert.equal(d.followWeight({ profile: r.profile, targets: r.targets, weights: at(180) }, today), null, 'settles');
  const own = d.followWeight({ profile: person, targets: { ...auto, protein: 200 }, weights: at(180) }, today);
  assert.equal(own.targets.protein, 200);
  assert.equal(own.targets.kcal, r.targets.kcal);
  const typed = { kcal: 2222, auto: false };
  assert.deepEqual(d.followWeight({ profile: person, targets: typed, weights: at(180) }, today).targets, typed);
  assert.equal(d.followWeight({ profile: person, targets: auto, weights: at(180, '2026-11-01') }, today), null, 'an old weigh-in is ignored');
  assert.equal(d.followWeight({ profile: null, targets: auto, weights: at(180) }, today), null);
});

test('finished days keep the target and burn they had', () => {
  const at = (lb) => { const profile = { ...person, weightLb: lb }; return { profile, targets: { ...d.plan(profile).targets, auto: true } }; };
  const [a, b, c, e] = [at(190), at(185), at(180), at(179)];
  let plans = d.keepPlan([], a, b, '2026-12-10');
  plans = d.keepPlan(plans, b, c, '2026-12-20');
  plans = d.keepPlan(plans, c, e, '2026-12-20');
  assert.equal(plans.length, 3, 'one per day it changed');
  const on = (day) => d.planOn({ plans, ...e }, day).profile.weightLb;
  assert.deepEqual(['2026-01-01', '2026-12-09', '2026-12-10', '2026-12-19', '2026-12-20', '2026-12-31'].map(on), [190, 190, 185, 185, 179, 179]);
  const burns = ['2026-12-09', '2026-12-20'].map((id) => ({ id, active: 300, workouts: [] }));
  const rows = d.dayTable({ entries: [], burns, plans, ...e }, ['2026-12-09', '2026-12-20'], () => null);
  assert.equal(rows[0].burned, d.energy(a.profile, burns[0]).total);
  assert.equal(rows[1].burned, d.energy(e.profile, burns[1]).total);
  assert.deepEqual(d.planOn({ plans: [], ...a }, '2026-12-01'), a, 'no changes yet');
  assert.equal(d.keepPlan([], { profile: null, targets: null }, a, '2026-12-10').length, 1, 'first setup covers earlier days too');
});

test('reaching the goal holds steady instead of flipping to a surplus', () => {
  const today = '2026-12-23';
  const profile = { ...person, weightLb: 170.4 };
  const r = d.followWeight({ profile, targets: { ...d.plan(profile).targets, auto: true }, weights: [{ id: today, lb: 169.6 }] }, today);
  assert.ok(r.reached && r.profile.rateLb === 0);
  assert.equal(r.targets.kcal, Math.round(d.plan(r.profile).maintain));
  const later = d.followWeight({ profile: r.profile, targets: r.targets, weights: [{ id: today, lb: 171 }] }, today);
  assert.ok(!later.reached && later.profile.rateLb === 0, 'and stays there');
});

test('weights from Google Health never replace ones logged here', () => {
  const have = [{ id: '2026-09-01', lb: 200, from: 'google' }, { id: '2026-12-01', lb: 190 }, { id: '2026-12-02', lb: 191, from: 'google' }, { id: '2026-12-03', lb: 189, from: 'google' }];
  const got = [{ date: '2026-12-01', lb: 195 }, { date: '2026-12-02', lb: 188.4 }, { date: '2026-12-04', lb: 188 }, { date: '2026-12-05', lb: 12 }];
  const { put, remove } = d.mergeWeights(have, got, '2026-11-01', '2026-12-31');
  assert.deepEqual(put, [{ id: '2026-12-02', lb: 188.4, from: 'google' }, { id: '2026-12-04', lb: 188, from: 'google' }], 'updates and adds, skips your own day and impossible numbers');
  assert.deepEqual(remove, ['2026-12-03'], 'deleted in Google, and older days outside the range stay');
});

test('weight trend smooths swings and catches up over gaps', () => {
  const t = d.weightTrend([{ id: '2026-12-03', lb: 196 }, { id: '2026-12-01', lb: 190 }, { id: '2026-12-02', lb: 190 }]);
  assert.deepEqual(t.map((x) => x.day), ['2026-12-01', '2026-12-02', '2026-12-03']);
  assert.ok(Math.abs(t[2].trend - 190.6) < 1e-9);
  assert.ok(d.weightTrend([{ id: '2026-11-01', lb: 200 }, { id: '2026-12-01', lb: 190 }])[1].trend < 191);
});

test('trend tables skip unlogged days instead of counting them as zero', () => {
  const days = d.dayList('2026-03-02', 14);
  assert.deepEqual([days[0], days.at(-1), days.length], ['2026-02-17', '2026-03-02', 14]);
  const rows = d.dayTable({ entries: [entry(food({ kcal: 2000 }), 1, { date: '2026-03-01' })], burns: [{ id: '2026-03-01', active: 300, steps: 5000, workouts: [] }], profile: person }, days, () => null);
  const eaten = (r) => (r.logged ? r.sum.kcal : null);
  assert.equal(rows.filter((r) => r.logged).length, 1);
  assert.deepEqual(d.bucket(rows, eaten, true).map((b) => b.value), [null, 2000]);
  assert.ok(rows.at(-2).burned > 1500 && rows.at(-1).burned === null);
});

test('chart axes are clean, and columns start at zero', () => {
  assert.deepEqual(d.axis([1850, 2210], false).ticks, [0, 1000, 2000, 3000]);
  const a = d.axis([-700, 200], false);
  assert.ok(a.min <= -700 && a.max >= 200 && a.ticks.includes(0));
  const w = d.axis([186.2, 190.4, 170], true);
  assert.ok(w.min >= 150 && w.max <= 200);
  assert.ok(d.axis([0], false).max > 0);
});

test('a search result alone can still be logged', () => {
  const f = d.fromSearch({ food_id: '1641', food_type: 'Generic', food_name: 'Chicken Breast', food_description: 'Per 101g - Calories: 197kcal | Fat: 7.79g | Carbs: 0.00g | Protein: 29.80g' });
  assert.deepEqual(f.nutrients, { kcal: 197, protein: 29.8, carbs: 0, fat: 7.79 });
  assert.equal(Math.round(d.entryNutrients(d.makeEntry(f, d.gramUnit(f), 202, 'x', 'Lunch')).kcal), 394);
  assert.deepEqual(d.fromSearch({ food_id: '2', food_name: 'Taco', food_description: 'Per 1 taco - Calories: 170kcal | Fat: 9.00g' }).servings, [{ label: '1 taco', factor: 1 }]);
});

test('usual foods follow the meal, and fade with time', () => {
  const at = (id, date, meal, n, qty = 1) => ({ ...entry(food({ kcal: 1 }, undefined, id), qty, { date, meal, at: n }) });
  const list = [at('eggs', '2026-12-18', 'Breakfast', 1, 3), at('eggs', '2026-12-19', 'Breakfast', 2, 2), at('eggs', '2026-12-20', 'Dinner', 5, 9), at('steak', '2026-12-20', 'Dinner', 4), at('old', '2026-09-20', 'Breakfast', 0)];
  assert.deepEqual(d.usual(list, 'Breakfast', '2026-12-21').map((e) => [e.food.id, e.qty]).slice(0, 2), [['eggs', 2], ['steak', 1]]);
  assert.equal(d.usual(list, 'Breakfast', '2026-12-21').at(-1).food.id, 'old');
  assert.equal(d.usual([entry(d.quickFood({ kcal: 300 }))], 'Lunch', '2026-12-21').length, 0);
});

test('contributors add up repeats and name what is unknown', () => {
  const soup = food({ kcal: 100, sodium: 800 }, undefined, 'soup');
  const c = d.contributors([entry(soup), entry(soup, 2), entry(food({ kcal: 50, sodium: 100 }, undefined, 'x')), entry({ ...food({ kcal: 5 }, undefined, 'y'), name: 'Mystery' })], 'sodium');
  assert.deepEqual(c.rows.map((r) => [r.amount, r.times]), [[2400, 2], [100, 1]]);
  assert.equal(c.total, 2500);
  assert.deepEqual(c.unlisted, ['Mystery']);
});

test('plain versions win over special ones', () => {
  const best = (q) => d.search(generic, q).map((f) => ({ f, s: d.relevance(q, { name: f.name }) })).sort((a, b) => b.s - a.s)[0].f;
  const per100 = (q) => best(q).nutrients.kcal;
  assert.ok(per100('white rice') > 120 && per100('white rice') < 140, best('white rice').name);
  assert.ok(per100('brown rice') > 105 && per100('brown rice') < 130, best('brown rice').name);
  for (const [q, name] of [['milk', /^Milk/], ['steak', /^Beef, steak|^Steak, /], ['coffee', /^Coffee, brewed/], ['salmon', /^Fish, salmon/], ['mashed potatoes', /^Potato, mashed/], ['strawberry', /^Strawberries/], ['tomatoes', /^Tomato/], ['cookies', /cookie/i], ['pizza', /^Pizza/]]) assert.match(best(q).name, name, q);
});

test('a workout that syncs before the day total still counts in full', () => {
  const early = d.energy(person, { active: 100, workouts: [{ minutes: 40, kcal: 400 }] });
  assert.equal(early.exercise, 400);
  assert.equal(early.tracker, 0);
  const none = d.energy(person, { active: 100, workouts: [] });
  assert.ok(early.above > 300 && none.above === 0);
});

test('limits turn red when passed, goals never do', () => {
  assert.deepEqual([d.tone('sodium', 2400, 2300), d.tone('sodium', 100, 2300), d.tone('fiber', 40, 28), d.tone('protein', 300, 100), d.tone('kcal', 2100, 2000)], ['over', 'limit', 'goal', 'protein', 'over']);
});

test('only the marinade that stays on the meat is counted', () => {
  assert.equal(d.marinadeKept({ total: 200, meat: 900, mode: 'drained' }), 0.225);
  assert.equal(d.marinadeKept({ total: 20, meat: 900, mode: 'drained' }), 1);
  assert.equal(d.marinadeKept({ total: 200, meat: 900, mode: 'drained', leftover: 150 }), 0.25);
  assert.equal(d.marinadeKept({ total: 200, meat: 900, mode: 'drained', leftover: 0 }), 1);
  assert.equal(d.marinadeKept({ total: 200, meat: 900, mode: 'all' }), 1);
  assert.equal(d.marinadeKept({ total: 200, mode: 'drained' }), 0.2);
  const g = [{ label: 'g', factor: 0.01 }];
  const r = d.recipeFood('r', 'R', [{ food: food({ kcal: 200 }, g, 'meat'), unit: 0, qty: 800 }, { food: food({ kcal: 900 }, g, 'oil'), unit: 0, qty: 100, keep: 0.25 }], 4);
  assert.equal(r.nutrients.kcal, (1600 + 225) / 4);
  assert.equal(r.weight, 825 / 4);
});

test('ingredients match a real food or nothing', () => {
  const name = (...names) => d.matchIngredient(generic, names)?.name;
  assert.equal(name('Olive oil'), 'Olive oil');
  assert.match(name('Chicken thigh, baked or broiled, skin not eaten'), /^Chicken thigh.*skin not eaten/);
  assert.equal(name('Cheese, Cheddar'), 'Cheese, Cheddar');
  assert.equal(name('Coconut milk, used in cooking'), 'Coconut milk, used in cooking');
  for (const [ask, want] of [['Flour, all-purpose', 'All-purpose flour'], ['Flour', 'All-purpose flour'], ['Salt, kosher', 'Salt'], ['Cumin, ground', 'Cumin'], ['Tofu, firm', 'Tofu, firm'], ['Chicken breast, raw', 'Chicken breast, skinless, raw weight'], ['Pasta, cooked', 'Pasta, cooked']]) assert.equal(name(ask), want, ask);
  assert.doesNotMatch(name('Chicken thigh, skin not eaten'), /raw weight/);
  assert.equal(name('Dragon scales'), undefined);
  assert.equal(name('Fish, salmon, wild sockeye', 'Fish, salmon, baked or broiled'), 'Fish, salmon, baked or broiled');
});

test('a pinch with no figure does not hide a nutrient, a real ingredient does', () => {
  const g = [{ label: 'g', factor: 0.01 }];
  const make = (grams) => d.recipeFood('r', 'R', [{ food: food({ kcal: 100, sugar: 10 }, g, 'a'), unit: 0, qty: 500 }, { food: food({ kcal: 300 }, g, 'b'), unit: 0, qty: grams }], 1).nutrients;
  assert.equal(make(5).sugar, 50);
  assert.equal(make(100).sugar, undefined);
});

test('bundled ingredients keep USDA’s own figures', () => {
  const at = (n) => generic.find((f) => f.name === n).nutrients;
  assert.equal(at('Salt').sodium, 38800);
  assert.equal(at('Chicken breast, skinless, raw weight').kcal, 120);
  assert.equal(at('Rolled oats, dry').kcal, 379);
  assert.equal(new Set(generic.map((f) => f.id)).size, generic.length);
});

test('raw weights come second unless asked for', () => {
  const top = (q) => d.search(generic, q).map((f) => [d.relevance(q, { name: f.name }), f.name]).sort((a, b) => b[0] - a[0])[0][1];
  for (const q of ['chicken breast', 'chicken thigh', 'salmon', 'cod', 'pork chop', 'bacon', 'pasta', 'quinoa']) assert.doesNotMatch(top(q), /raw weight|dry$/, q);
  assert.equal(top('chicken breast raw'), 'Chicken breast, skinless, raw weight');
  assert.equal(top('dry pasta'), 'Pasta, dry');
  assert.equal(top('salt'), 'Salt');
});

test('uncooked foods take the uncooked weight', () => {
  const pick = (...names) => d.matchIngredient(generic, names);
  assert.equal(pick('Ahi tuna, raw weight', 'Fish, tuna, cooked').name, 'Ahi tuna, raw weight');
  assert.ok(d.isUncooked(pick('Ahi tuna, raw weight')) && d.isUncooked(pick('Pasta, dry')) && !d.isUncooked(pick('Fish, tuna, cooked')) && !d.isUncooked(pick('Olive oil')) && !d.isUncooked(pick('Chicken thigh, baked or broiled, skin not eaten')));
});

test('what fits: nothing over budget, protein first when it is short, familiar foods ahead of strangers', () => {
  const f = (id, kcal, protein, more = {}) => ({ id, name: id, source: 'My food', nutrients: { kcal, protein }, servings: [{ label: 'serving', factor: 1 }], ...more });
  const eat = (food, at, meal = 'Dinner') => ({ id: food.id + at, at, date: '2026-12-20', meal, qty: 1, unit: 0, food });
  const chicken = f('chicken', 250, 45), cake = f('cake', 250, 3), feast = f('feast', 900, 60), mustard = f('mustard', 10, 1), waiting = { ...f('fs-1', 0, 0), nutrients: {}, waiting: true };
  const entries = [eat(cake, 5), eat(chicken, 4), eat(feast, 3), eat(mustard, 2), eat(waiting, 1)];
  const go = (left, extra = {}) => d.fitting({ entries, meal: 'Dinner', today: '2026-12-21', left, ...extra });
  assert.deepEqual(go({ kcal: 600, protein: 50 }).map((r) => r.items[0].food.id), ['chicken', 'cake']);
  assert.equal(go({ kcal: 600, protein: 0 })[0].items[0].food.id, 'cake', 'with no protein needed, the most usual food leads');
  assert.deepEqual(go({ kcal: 40, protein: 50 }), []);
  const simple = [[f('usda-1', 100, 5), 2], [chicken, 1]];
  const rows = go({ kcal: 600, protein: 50 }, { simple, meals: [{ id: 'm', name: 'Pair', items: [eat(chicken, 1), eat(cake, 1)] }, { id: 'n', name: 'Unknown', items: [eat(waiting, 1)] }] });
  assert.deepEqual(rows.map((r) => r.meal?.name || r.items[0].food.id).sort(), ['Pair', 'cake', 'chicken', 'usda-1']);
  assert.equal(rows.find((r) => r.items[0].food.id === 'usda-1').kcal, 200);
  assert.deepEqual(d.leftover({ kcal: 2000, protein: 100 }, [eat(feast, 1)], [eat(chicken, 1)]), { kcal: 850, protein: 0 });
});

test('every simple suggestion is a real USDA food with a sensible portion', () => {
  for (const [name, count] of d.SIMPLE) {
    const food = generic.find((x) => x.name === name);
    assert.ok(food, name);
    const kcal = food.nutrients.kcal * food.servings[0].factor * count;
    assert.ok(kcal >= 40 && kcal <= 450, `${name} ${kcal}`);
  }
});

test('corrections stick: the next guess moves toward yours, and a swapped food is remembered', () => {
  const rice = d.fromGeneric(['r', 'Rice, white, cooked', [130, 3, 28, 0.3], []]);
  const item = (qty, more = {}) => ({ estimate: 'photo', asked: 'White rice', grams: 150, shown: 150, byWeight: true, food: rice, unit: d.gramUnit(rice), qty, ...more });
  assert.deepEqual(d.learn([], item(150)), [], 'an unchanged guess teaches nothing');
  let l = d.learn([], item(220));
  const first = 150 * d.portionFactor(l, 'photo', 'cooked white rice', 'x');
  assert.ok(first > 170 && first < 190, first);
  for (let i = 0; i < 4; i++) l = d.learn(l, item(220));
  const later = 150 * d.portionFactor(l, 'photo', 'white rice', 'x');
  assert.ok(later > 200 && later < 221, later);
  assert.equal(l.length, 1);
  assert.ok(d.portionFactor(l, 'photo', 'steamed jasmine rice', rice.id) > 1.2, 'the same food under another name');
  assert.equal(d.portionFactor(l, 'said', 'white rice', rice.id), 1, 'photos and descriptions are separate');
  assert.deepEqual(d.learn([], item(220, { exact: true })), [], 'a stated weight is not a guess');
  assert.ok(150 * d.portionFactor(d.learn([], item(9000)), 'photo', 'white rice') <= 450);
  const swapped = d.learn([], { ...item(150), swapped: true, food: { id: 'fs-9', name: 'SECRET NAME', servings: rice.servings, nutrients: { kcal: 1 } } });
  assert.deepEqual(d.lessonFor(swapped, 'photo', 'white rice').pick, { id: 'fs-9', typed: 'White rice' });
  assert.ok(!JSON.stringify(swapped).includes('SECRET'));
  assert.deepEqual(d.learn([], { food: rice, unit: 0, qty: 1 }), [], 'foods you picked yourself teach nothing');
});

test('a changed count is where the next photo of that food starts', () => {
  const taco = { id: 'fs-7', name: 'SECRET', servings: [{ label: '1 taco', factor: 1 }, { label: 'g', factor: 0.01 }], nutrients: { kcal: 190 } };
  const item = (qty, more = {}) => ({ estimate: 'photo', asked: 'Beef taco', grams: 90, shown: 1, count: 1, byWeight: false, food: taco, unit: 0, qty, ...more });
  assert.deepEqual(d.learn([], item(1)), [], 'an unchanged count teaches nothing');
  const l = d.learn([], item(3));
  assert.equal(d.usualCount(l, 'photo', 'beef tacos', 'fs-7'), 3);
  assert.equal(d.usualCount(l, 'photo', 'beef taco', 'fs-8'), undefined, 'only for the same food');
  assert.equal(d.portionFactor(l, 'photo', 'beef taco', 'fs-7'), 1, 'a count never changes weights');
  assert.equal(d.usualCount(d.learn([], item(150, { unit: 1 })), 'photo', 'beef taco', 'fs-7'), 1.5, 'entered in grams');
  assert.equal(d.learn(l, item(3, { shown: 3 })), l, 'agreeing changes nothing');
  assert.equal(d.usualCount(d.learn(l, item(1, { shown: 3 })), 'photo', 'beef taco', 'fs-7'), 1);
  assert.deepEqual(d.learn([], item(3, { estimate: 'said' })), [], 'a count you said is not a guess');
  assert.deepEqual(d.learn([], item(200, { food: { ...taco, waiting: true } })), [], 'nothing is learned without the food’s details');
  assert.ok(!JSON.stringify(l).includes('SECRET'));
});

test('a correction keeps the words and weights needed to show it', () => {
  const rice = d.fromGeneric(['r', 'Rice, white, cooked', [130, 3, 28, 0.3], []]);
  const [l] = d.learn([], { estimate: 'photo', asked: 'White rice', grams: 150, shown: 150, byWeight: true, food: rice, unit: d.gramUnit(rice), qty: 220 });
  assert.equal(l.label, 'White rice');
  assert.deepEqual(l.last, [150, 220]);
});

test('swapping a food in the diary teaches the next photo, but not the amount', () => {
  const pie = { id: 'usda-1', name: 'Shepherd\'s pie', servings: [{ label: 'g', factor: 0.01 }], nutrients: { kcal: 123 } };
  const mine = { ...pie, id: 'mine-1', name: 'Costco Shepherd\'s Pie' };
  const l = d.learnSwap([], { estimate: 'photo', food: pie }, mine);
  assert.equal(d.lessonFor(l, 'photo', 'Shepherd\'s Pie').pick.id, 'mine-1', 'an entry from before the words were kept');
  assert.equal(d.portionFactor(l, 'photo', 'shepherd\'s pie', 'mine-1'), 1);
  assert.equal(d.learnSwap([], { estimate: 'photo', asked: 'Cottage pie', food: pie }, mine)[0].label, 'Cottage pie');
  assert.deepEqual(d.learnSwap([], { food: pie }, mine), [], 'a food you picked yourself teaches nothing');
  assert.deepEqual(d.learnSwap([], { estimate: 'photo', asked: 'Pie', food: mine }, mine), [], 'the same food again');
  assert.deepEqual(d.learnSwap([], { estimate: 'photo', food: { ...pie, name: 'Rice, white, cooked' } }, mine), []);
});

test('your own foods are found when misspelled or missing a word, and others stay out', () => {
  const own = (name) => ({ id: name, name, source: 'My food', servings: [{ label: 'serving', factor: 1 }], nutrients: { kcal: 230 } });
  for (const name of ['Costco Shepherd’s Pie', 'Costco shepard\'s pie', 'costco shepards pie', 'Shepherds pie', 'Shepard’s pie']) {
    for (const q of ['costco Shepherd\'s pie', 'Shepherd\'s pie']) assert.equal(d.searchOwn([own('Apple pie'), own('Beer'), own(name)], q)[0]?.name, name, `${name} for ${q}`);
  }
  assert.deepEqual(d.searchOwn([own('Apple pie')], 'shepherd\'s pie'), []);
  assert.deepEqual(d.searchOwn([own('Beer')], 'beef'), []);
  assert.deepEqual(d.searchOwn([own('Beer')], ''), []);
});

test('deleting a food forgets the pick and count, and keeps what was learned about weights', () => {
  const l = (more) => ({ kind: 'photo', name: 'pie', logs: [], foodId: 'mine-1', ...more });
  assert.deepEqual(d.withoutFood([l({ pick: { id: 'mine-1' } }), l({ amount: 2 })], 'mine-1'), []);
  assert.deepEqual(d.withoutFood([l({ logs: [0.4], pick: { id: 'mine-1' }, amount: 2 })], 'mine-1'), [l({ logs: [0.4], foodId: '' })]);
  const other = [l({ foodId: 'x', pick: { id: 'x' } })];
  assert.deepEqual(d.withoutFood(other, 'mine-1'), other);
});

test('logging a food again on another day leaves its photo behind', () => {
  const [c] = d.copyEntries([{ id: 'a', at: 1, date: '2026-12-22', meal: 'Lunch', photo: 'p', qty: 2 }], '2026-12-23');
  assert.ok(!('photo' in c));
  assert.equal(c.qty, 2);
});

test('a misread label is noticed, and an ordinary one is not', () => {
  assert.equal(d.labelDoubt({ kcal: 230, protein: 3, carbs: 37, fat: 8, fiber: 4 }), false);
  assert.equal(d.labelDoubt({ kcal: 90, protein: 2, carbs: 24, fat: 3, fiber: 15 }), false, 'high fiber');
  assert.equal(d.labelDoubt({ kcal: 23, protein: 3, carbs: 37, fat: 8 }), true);
  assert.equal(d.labelDoubt({ kcal: 230, protein: 3, carbs: 37, fat: 80 }), true);
  assert.equal(d.labelDoubt({ kcal: 230, protein: 3 }), false);
});

test('map listings join the right chain, at its nearest spot, yours first', () => {
  assert.equal(d.chainAt('Pokeworks'), 'Poke Works');
  assert.equal(d.chainAt('In-N-Out Burger'), 'In-N-Out');
  assert.equal(d.chainAt('McDonald’s'), 'McDonald\'s');
  assert.equal(d.chainAt('The Habit Burger Grill'), 'The Habit');
  assert.equal(d.chainAt('Cavalli Pizza'), null);
  const here = { lat: 34, lon: -118 };
  const at = (name, up, chain = true) => ({ name, chain, lat: 34 + up / 69.1, lon: -118 });
  const { chains, others } = d.nearbyChains([at('Subway', 2), at('Subway', 1), at('Taco Bell', 0.5), at('Chipotle Mexican Grill', 2.5), at('Fancy Brand', 0.1), at('Joe\'s Diner', 0.2, false)], here, ['Chipotle']);
  assert.deepEqual(chains.map((c) => c.chain), ['Chipotle', 'Taco Bell', 'Subway', 'Fancy Brand']);
  assert.ok(Math.abs(chains[2].miles - 1) < 0.02, String(chains[2].miles));
  assert.equal(others, 1);
});

test('a meal gets its share of what is left, less what it already holds', () => {
  const target = { kcal: 2000, protein: 150, carbs: 200, fat: 65 };
  const ate = (meal, kcal, protein) => ({ meal, qty: 1, unit: 0, food: { id: 'a', name: 'a', source: 'My food', nutrients: { kcal, protein, carbs: 0, fat: 0 }, servings: [{ label: 'serving', factor: 1 }] } });
  const lunch = d.mealAim(target, [ate('Breakfast', 500, 30)], 'Lunch', 12);
  assert.deepEqual(lunch.later, ['Dinner', 'Snacks']);
  assert.equal(Math.round(lunch.aim.kcal), 600);
  assert.equal(Math.round(lunch.aim.protein), 48);
  assert.equal(Math.round(d.mealAim(target, [ate('Breakfast', 500, 30)], 'Lunch', 12, [ate('', 200, 10)]).aim.kcal), 400, 'the plate counts toward this meal');
  // Dinner late, with nothing to come but a snack.
  assert.equal(Math.round(d.mealAim(target, [ate('Lunch', 1100, 60)], 'Dinner', 19).aim.kcal), 700);
  assert.deepEqual(d.mealAim(target, [], 'Snacks', 16).later, ['Dinner']);
  const over = d.mealAim(target, [ate('Lunch', 2500, 60)], 'Dinner', 19);
  assert.equal(over.left.kcal, 0);
  assert.equal(over.aim.kcal, 0);
});

test('orders stay under the cap, chase protein, and skip sauces, drinks and near-twins', () => {
  const i = (name, kcal, protein, carbs, fat, per = '1 serving') => ({ name, kcal, protein, carbs, fat, per });
  const menu = [i('Grilled Chicken Sandwich', 390, 37, 44, 7), i('Grilled Chicken Sandwich (no mayo)', 380, 37, 44, 6), i('Side Salad', 80, 5, 8, 4), i('Double Cheeseburger', 740, 40, 50, 42), i('Large Fries', 480, 6, 60, 23), i('Ranch Dressing', 200, 1, 2, 22), i('Vanilla Shake', 500, 12, 80, 15), i('Chicken', 100, 20, 0, 2, '100 g')];
  const aim = { kcal: 500, protein: 40, carbs: 55, fat: 16 };
  const got = d.orders(menu, aim, 575, { count: 5 });
  assert.ok(got.length >= 2);
  for (const o of got) { assert.ok(o.kcal <= 575); assert.doesNotMatch(o.parts.map((p) => p.name).join(), /Ranch|Shake|Double|^Chicken$/); }
  assert.match(got[0].parts[0].name, /Grilled Chicken/);
  assert.ok(got.every((o) => new Set(o.parts.map((p) => p.name.replace(/ \(.*/, ''))).size === o.parts.length), 'no pair of the same dish');
  const taco = d.orders([i('Crunchy Taco', 170, 8, 13, 9, '1 taco')], { kcal: 350, protein: 20, carbs: 40, fat: 15 }, 400);
  assert.equal(taco[0].parts.length, 2);
  assert.deepEqual(d.orders(menu, { kcal: 30, protein: 5 }, 30), []);
  const costco = d.orders([i('Almonds', 400, 15, 10, 30), i('Chicken Caesar Salad', 420, 38, 25, 20)], aim, 575, { chain: 'Costco' });
  assert.deepEqual(costco.map((o) => o.parts[0].name), ['Chicken Caesar Salad']);
});

test('a 100 calorie package logs as 100 calories, in packages or in the grams the app fills in', () => {
  let packs = 0;
  for (const food of generic) food.servings.forEach((s, unit) => {
    if (!/^1 100[ -]calorie package/.test(s.label)) return;
    packs++;
    const kcal = (u, qty) => Math.round(d.entryNutrients({ food, unit: u, qty }).kcal);
    assert.equal(kcal(unit, 1), 100, food.name);
    assert.equal(kcal(d.gramUnit(food), d.round(d.itemGrams({ food, unit, qty: 1 }))), 100, food.name);
  });
  assert.ok(packs > 90);
  // Other sizes keep USDA's weight.
  const fish = generic.find((f) => f.name === 'Crackers, cheese (Goldfish)');
  assert.equal(fish.servings.find((s) => s.label === '1 cup').factor, 0.5);
});
