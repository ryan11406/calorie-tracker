// What the diary adds up to over time: measured burn, the weekly check-in, patterns, and foods for a gap.
import * as d from './diary.js';

const KCAL_PER_LB = 3500;
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

// A straight line through the weigh-ins, and how unsure its slope is.
export function weightSlope(weights) {
  const n = weights.length;
  if (n < 3) return null;
  const x = weights.map((w) => Date.parse(w.id) / 86400000);
  const y = weights.map((w) => w.lb);
  const [mx, my] = [mean(x), mean(y)];
  const sxx = x.reduce((t, v) => t + (v - mx) ** 2, 0);
  if (!sxx) return null;
  const slope = x.reduce((t, v, i) => t + (v - mx) * (y[i] - my), 0) / sxx;
  const left = y.reduce((t, v, i) => t + (v - my - slope * (x[i] - mx)) ** 2, 0);
  return { perDay: slope, error: Math.sqrt(left / (n - 2) / sxx) };
}

// Real burn over the last four weeks: what you ate, plus what your weight says came out of storage.
// Needs two weeks of weigh-ins and food. A day logged at under half of resting burn is taken as unfinished and left out.
export const NEEDS = { weighIns: 6, span: 14, logged: 12 };
export function measuredBurn(state, today) {
  if (!state.profile) return { ready: false, why: 'profile' };
  const from = d.step(today, -28);
  const recent = state.weights.filter((w) => w.id >= from && w.id <= today).sort((a, b) => a.id.localeCompare(b.id));
  const span = recent.length ? Math.round((Date.parse(recent.at(-1).id) - Date.parse(recent[0].id)) / 86400000) : 0;
  const days = d.dayList(d.step(today, -1), 28).filter((day) => !recent.length || day >= recent[0].id);
  const table = d.dayTable(state, days, () => null);
  const half = d.restingBurn(state.profile) / 2;
  const full = table.filter((r) => r.logged && !r.partial.has('kcal') && r.sum.kcal >= half);
  const have = { weighIns: recent.length, span, logged: full.length };
  if (Object.keys(NEEDS).some((k) => have[k] < NEEDS[k]) || full.length < days.length * 0.6) return { ready: false, why: 'data', have, skipped: table.filter((r) => r.logged).length - full.length };
  const line = weightSlope(recent);
  const eaten = mean(full.map((r) => r.sum.kcal));
  const kcal = eaten - line.perDay * KCAL_PER_LB;
  // Weigh-ins on nearby days swing together, so the plain error is too hopeful. Widened to allow for that.
  const margin = line.error * KCAL_PER_LB * 1.6;
  if (margin > 450) return { ready: false, why: 'noisy', have };
  // What the app's own estimate said for the same days, before any correction.
  const burnOn = new Map(state.burns.map((b) => [b.id, b]));
  const guess = mean(full.map((r) => {
    const profile = { ...d.planOn(state, r.day).profile, burnFix: 0 };
    const e = d.energy(profile, burnOn.get(r.day));
    return profile.addBurned ? e.bmr + e.baseline + e.above : e.bmr + e.baseline;
  }));
  return { ready: true, kcal, margin, eaten, guess, perWeek: line.perDay * 7, logged: full.length, days: days.length, weighIns: recent.length, skipped: table.filter((r) => r.logged).length - full.length };
}

// What to change, if anything. Moves at most 150 calories a week, and leaves gaps smaller than the likely error alone.
export const WEEKLY_STEP = 150;
export function checkIn(state, today) {
  const got = measuredBurn(state, today);
  if (!got.ready) return got;
  const now = state.profile.burnFix || 0;
  const want = Math.max(-600, Math.min(600, got.kcal - got.guess));
  const gap = want - now;
  got.gap = gap;
  if (Math.abs(gap) < Math.max(60, got.margin * 0.6)) return { ...got, change: null };
  const burnFix = Math.round((now + Math.max(-WEEKLY_STEP, Math.min(WEEKLY_STEP, gap))) / 10) * 10;
  if (!state.targets?.auto) return { ...got, change: null, manual: true };
  const profile = { ...state.profile, burnFix };
  const next = d.plan(profile);
  if (next.error || next.targets.kcal === state.targets.kcal) return { ...got, change: null, floored: !!next.floored };
  const targets = d.replan(state.targets, state.profile, next.targets);
  return { ...got, floored: next.floored, change: { profile, targets, by: next.targets.kcal - state.targets.kcal, more: Math.abs(gap) > WEEKLY_STEP } };
}
export const checkInDue = (last, today) => !last || d.step(last, 7) <= today;

// The last seven finished days against the seven before.
export function weekSummary(state, today, targetFor) {
  const side = (last) => {
    const table = d.dayTable(state, d.dayList(last, 7), targetFor);
    const logged = table.filter((r) => r.logged);
    const aimed = logged.filter((r) => r.target?.protein);
    return {
      logged: logged.length, kcal: mean(logged.map((r) => r.sum.kcal).filter((v) => v != null)), target: mean(logged.map((r) => r.target?.kcal).filter((v) => v != null)),
      proteinDays: aimed.length ? aimed.filter((r) => (r.sum.protein || 0) >= r.target.protein * 0.95).length : null, protein: mean(logged.map((r) => r.sum.protein).filter((v) => v != null)),
      steps: mean(table.map((r) => r.steps).filter((v) => v != null)),
    };
  };
  const end = d.step(today, -1);
  return { now: side(end), before: side(d.step(end, -7)) };
}

// When the goal weight arrives at the pace of the last four weeks, not the planned one.
export function goalDate(state, today) {
  const goal = state.profile?.goalLb;
  const recent = state.weights.filter((w) => w.id >= d.step(today, -28) && w.id <= today).sort((a, b) => a.id.localeCompare(b.id));
  if (!goal || recent.length < NEEDS.weighIns || Date.parse(recent.at(-1).id) - Date.parse(recent[0].id) < NEEDS.span * 86400000) return null;
  const { perDay, error } = weightSlope(recent);
  const now = d.weightTrend(state.weights).at(-1).trend;
  const days = (goal - now) / perDay;
  return Math.abs(perDay) > Math.max(0.02, error * 2) && days > 0 && days < 730 ? { day: d.step(today, Math.round(days)), perWeek: perDay * 7 } : null;
}
export function weightChanges(weights, today, spans = [7, 30, 90]) {
  const trend = d.weightTrend(weights);
  const now = trend.at(-1);
  return spans.map((span) => {
    const then = trend.findLast((t) => t.day <= d.step(today, -span));
    // A weigh-in from long before the span would measure something else.
    return { span, lb: now && then && then !== now && then.day >= d.step(today, -span - Math.max(4, span * 0.2)) ? now.trend - then.trend : null };
  });
}

// Averages by day of the week, by meal, and foods that go with higher or lower days.
export function patterns(state, days, today, targetFor) {
  const table = d.dayTable(state, days.filter((day) => day !== today), targetFor).filter((r) => r.logged && r.sum.kcal > 0);
  const byWeekday = Array.from({ length: 7 }, (_, i) => { const list = table.filter((r) => d.weekdayOf(r.day) === i); return { weekday: i, count: list.length, kcal: list.length > 1 ? mean(list.map((r) => r.sum.kcal)) : null }; });
  const wanted = new Set(table.map((r) => r.day));
  const entries = state.entries.filter((e) => wanted.has(e.date) && e.meal !== 'Water');
  const all = d.totals(entries).sum.kcal || 0;
  const meals = d.MEALS.map((meal) => { const kcal = d.totals(entries.filter((e) => e.meal === meal)).sum.kcal || 0; return { meal, kcal: table.length ? kcal / table.length : 0, share: all ? kcal / all : 0 }; });
  const weekend = table.filter((r) => [0, 6].includes(d.weekdayOf(r.day))).map((r) => r.sum.kcal);
  const week = table.filter((r) => ![0, 6].includes(d.weekdayOf(r.day))).map((r) => r.sum.kcal);
  const gap = weekend.length > 2 && week.length > 4 ? mean(weekend) - mean(week) : null;
  // Compared with days of the same kind, so a food you only have on Saturdays isn't blamed for Saturday.
  const usual = (r) => mean(table.filter((x) => [0, 6].includes(d.weekdayOf(x.day)) === [0, 6].includes(d.weekdayOf(r.day))).map((x) => x.sum.kcal));
  const extra = new Map(table.map((r) => [r.day, r.sum.kcal - usual(r)]));
  const foods = new Map();
  for (const e of entries) {
    const key = e.food.id.startsWith('quick-') ? `quick ${e.food.name}` : e.food.id;
    if (e.food.name === 'Quick add') continue;
    const f = foods.get(key) || { name: e.food.name, days: new Set() };
    f.days.add(e.date);
    foods.set(key, f);
  }
  const links = [...foods.values()].filter((f) => f.days.size >= 5 && table.length - f.days.size >= 5).map((f) => {
    const on = [...f.days].map((day) => extra.get(day));
    const off = table.filter((r) => !f.days.has(r.day)).map((r) => extra.get(r.day));
    return { name: f.name, days: f.days.size, by: mean(on) - mean(off) };
  }).filter((f) => Math.abs(f.by) >= 150).sort((a, b) => Math.abs(b.by) - Math.abs(a.by));
  return { days: table.length, byWeekday, meals, gap, links: links.slice(0, 3) };
}

// Simple foods that are rich in something, besides the ones What fits already uses: [exact USDA name, first servings]
const RICH = [['Lentils (general)', 1], ['Black beans (general)', 0.5], ['Chickpeas (general)', 0.5], ['Raspberries, raw', 1], ['Pear, raw', 1], ['Avocado, raw', 5], ['Kiwi fruit, raw', 2], ['Potato, baked (general)', 1],
  ['Pumpkin seeds, unsalted', 1], ['Fish, sardines, canned', 1], ['Fish, tuna, canned', 1], ['Kale, fresh, cooked, no added fat', 1], ['Milk, fat free (skim)', 1], ['Soy milk, unsweetened', 1], ['Cereal, bran flakes, plain', 1]];
export const RICH_FOODS = [...d.SIMPLE, ...RICH];
export const FILLABLE = ['protein', 'fiber', 'potassium', 'calcium', 'iron', 'vitaminD'];
// Foods that add the most of one nutrient for their calories and still fit the day. Ones you already eat get a push.
export function richIn(key, { entries = [], foods = [], simple = [], gap, left, meal, today, limit = 6 }) {
  if (!FILLABLE.includes(key) || !(gap > 0) || !(left >= 40)) return [];
  const seen = new Set();
  const out = [];
  const add = (item, known) => {
    if (seen.has(item.food.id) || item.food.waiting) return;
    seen.add(item.food.id);
    const n = d.entryNutrients(item);
    const amount = n[key];
    if (!(n.kcal >= 5) || n.kcal > left || !(amount >= gap * 0.08)) return;
    const reach = Math.min(1, amount / gap);
    out.push({ item, amount, kcal: n.kcal, score: reach + Math.min(1, reach / Math.max(0.05, n.kcal / left) / 2) * 0.35 + known });
  };
  for (const e of d.usual(entries, meal, today, 150)) add(e, 0.15);
  const one = (food, count = 1) => ({ food, unit: 0, qty: food.servings[0].label === 'g' ? 100 : count });
  for (const f of foods) if (f.favorite || f.source.startsWith('My ')) add(one(f), 0.1);
  for (const [food, count] of simple) add(one(food, count), 0);
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}
