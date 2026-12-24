import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as d from '../diary.js';
import * as i from '../insights.js';

const today = '2026-12-23';
const profile = { sex: 'male', age: 31, heightIn: 71, weightLb: 187, goalLb: 175, rateLb: 1, activity: 0.2, addBurned: true };
const targets = { ...d.plan(profile).targets, auto: true };
const food = (kcal, more = {}) => ({ id: 'f' + kcal, name: 'Food ' + kcal, source: 'My food', nutrients: { kcal, protein: 20, ...more }, servings: [{ label: 'serving', factor: 1 }] });
const eat = (day, kcal, f = food(kcal), meal = 'Lunch') => d.makeEntry(f, 0, 1, day, meal);
// Four weeks of steady eating while weight falls in a straight line, with a little noise.
const steady = (kcal, perWeek, extra = {}) => {
  const days = d.dayList(today, 29);
  return { entries: days.slice(0, -1).map((day) => eat(day, kcal)), weights: days.map((id, n) => ({ id, lb: 190 + (perWeek / 7) * n + (n % 2 ? 0.4 : -0.4) })), burns: [], foods: [], meals: [], plans: [], profile, targets, ...extra };
};

test('measured burn is food eaten plus what the scale says came out of storage', () => {
  const m = i.measuredBurn(steady(2000, -1), today);
  assert.ok(m.ready);
  assert.ok(Math.abs(m.kcal - 2500) < 40, String(m.kcal));
  assert.ok(m.margin > 0 && m.margin < 200);
  assert.ok(Math.abs(m.guess - d.plan(profile).maintain) < 1);
});

test('no measured burn without enough weigh-ins, logged days or steadiness', () => {
  const s = steady(2000, -1);
  assert.equal(i.measuredBurn({ ...s, weights: s.weights.slice(-4) }, today).why, 'data');
  assert.equal(i.measuredBurn({ ...s, entries: s.entries.slice(-6) }, today).why, 'data');
  assert.equal(i.measuredBurn({ ...s, profile: null }, today).why, 'profile');
  const wild = { ...s, weights: s.weights.filter((_, n) => n > 13 && n % 2 === 0).map((w, n) => ({ ...w, lb: w.lb + (n % 3 ? 5 : -5) })) };
  assert.equal(i.measuredBurn(wild, today).ready, false);
});

test('a day that was barely logged does not drag measured burn down', () => {
  const s = steady(2000, -1);
  const gappy = { ...s, entries: s.entries.map((e, n) => (n % 7 === 3 ? eat(e.date, 200) : e)) };
  const m = i.measuredBurn(gappy, today);
  assert.equal(m.skipped, 4);
  assert.ok(Math.abs(m.kcal - 2500) < 40);
});

test('a check-in moves the target toward measured burn, at most 150 a week', () => {
  const s = steady(2000, -1); // burns 2500, estimated about 2180
  const c = i.checkIn(s, today);
  assert.equal(c.change.profile.burnFix, 150);
  assert.equal(c.change.by, 150);
  assert.equal(c.change.targets.kcal, targets.kcal + 150);
  assert.equal(c.change.targets.auto, true);
  assert.ok(c.change.more);
  // Accepted, the next one carries on from there and then stops.
  const later = i.checkIn({ ...s, profile: { ...profile, burnFix: 320 }, targets: { ...d.plan({ ...profile, burnFix: 320 }).targets, auto: true } }, today);
  assert.equal(later.change, null);
});

test('a check-in never goes below the safe minimum and leaves a typed target alone', () => {
  const s = steady(1700, 0); // burns 1700
  const c = i.checkIn(s, today);
  assert.ok(!c.change || c.change.targets.kcal >= d.calorieFloor('male'));
  assert.equal(i.checkIn({ ...s, targets: { ...targets, auto: false } }, today).change, null);
});

test('check-ins come once a week', () => {
  assert.ok(i.checkInDue(undefined, today));
  assert.ok(!i.checkInDue('2026-12-17', today));
  assert.ok(i.checkInDue('2026-12-16', today));
});

test('the correction shows up in burn and in the plan, and survives a new weigh-in', () => {
  const fixed = { ...profile, burnFix: 100 };
  assert.equal(Math.round(d.energy(fixed).total - d.energy(profile).total), 100);
  assert.equal(d.plan(fixed).targets.kcal - d.plan(profile).targets.kcal, 100);
  const to = d.followWeight({ profile: fixed, targets: { ...d.plan(fixed).targets, auto: true }, weights: [{ id: today, lb: 185 }] }, today);
  assert.equal(to.profile.burnFix, 100);
});

test('higher days keep the weekly total and protein, and respect the minimum', () => {
  const shift = { days: [5, 6], extra: 300 };
  const week = d.dayList('2026-12-26', 7).map((day) => d.dayTargets({ kcal: 2100, protein: 140, carbs: 200, fat: 70, shift }, { ...profile, addBurned: false }, null, day));
  assert.ok(Math.abs(week.reduce((t, x) => t + x.kcal, 0) - 14700) <= 5);
  assert.deepEqual(week.map((x) => x.kcal), [1980, 1980, 1980, 1980, 1980, 2400, 2400]);
  assert.ok(week.every((x) => x.protein === 140));
  assert.equal(d.shiftFor({ days: [5, 6], extra: 500 }, 1540, 1500, 1), -40);
  assert.equal(d.shiftFor({ days: [5, 6], extra: 500 }, 1540, 1500, 5), 100);
  assert.equal(d.shiftFor({ days: [], extra: 500 }, 2000, 1500, 5), 0);
  // No shift set: exactly what it was before.
  assert.deepEqual(d.dayTargets(targets, profile, null, today), d.dayTargets(targets, profile, null));
});

test('goal date follows your real pace and stays quiet when there is none', () => {
  const g = i.goalDate(steady(2000, -1), today);
  assert.ok(Math.abs(g.perWeek + 1) < 0.1);
  assert.ok(g.day > '2027-02-01' && g.day < '2027-05-01', g.day);
  assert.equal(i.goalDate(steady(2000, 0.5), today), null);
  assert.equal(i.goalDate(steady(2000, 0), today), null);
});

test('weight change needs a weigh-in near the start of the span', () => {
  const [a, b] = i.weightChanges([{ id: '2026-12-01', lb: 190 }, { id: '2026-12-16', lb: 188 }, { id: today, lb: 187 }], today, [7, 90]);
  assert.ok(a.lb < 0);
  assert.equal(b.lb, null);
});

test('patterns compare weekends and never blame a weekend-only food for the weekend', () => {
  const days = d.dayList(today, 43);
  const wk = (day) => [0, 6].includes(d.weekdayOf(day));
  const brunch = { ...food(600), id: 'brunch', name: 'Brunch' };
  const chips = { ...food(400), id: 'chips', name: 'Chips' };
  const entries = days.flatMap((day, n) => [eat(day, 1800), ...(wk(day) ? [eat(day, 0, brunch, 'Breakfast')] : []), ...(!wk(day) && n % 3 === 0 ? [eat(day, 0, chips, 'Snacks')] : [])]);
  const p = i.patterns({ entries, burns: [], profile, targets, plans: [] }, days, today, () => null);
  assert.ok(p.gap > 400);
  assert.deepEqual(p.links.map((l) => l.name), ['Chips']);
  assert.ok(Math.abs(p.meals.reduce((t, m) => t + m.share, 0) - 1) < 1e-9);
});

test('foods for a gap fit the calories left, and every simple food exists', () => {
  const generic = JSON.parse(readFileSync(new URL('../data/generic.json', import.meta.url))).map(d.fromGeneric);
  const simple = i.RICH_FOODS.map(([name, count]) => [generic.find((f) => f.name === name), count]);
  assert.ok(simple.every(([f]) => f), i.RICH_FOODS.filter((_, n) => !simple[n][0]).join());
  for (const key of i.FILLABLE) {
    const got = i.richIn(key, { simple, gap: d.DAILY_VALUES[key] || 60, left: 400, meal: 'Dinner', today });
    assert.ok(got.length >= 3, key);
    assert.ok(got.every((r) => r.kcal <= 400 && r.amount > 0));
  }
  assert.deepEqual(i.richIn('sodium', { simple, gap: 100, left: 400, today }), []);
});

test('the week summary counts finished days only', () => {
  const s = steady(2000, -1);
  const { now, before } = i.weekSummary({ ...s, entries: [...s.entries, eat(today, 9000)] }, today, () => targets);
  assert.equal(now.kcal, 2000);
  assert.equal(now.logged, 7);
  assert.equal(before.logged, 7);
  assert.equal(now.proteinDays, 0);
});
