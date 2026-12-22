// The diary screens: today, adding food, targets and backup.
import * as store from './store.js';
import * as d from './diary.js';
import { localDate } from './food.js';
import { makeKey, seal, unseal } from './backup.js';

const $ = (id) => document.getElementById(id);
export function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), typeof props === 'string' ? { textContent: props } : props);
  node.append(...kids.flat().filter((k) => k !== null && k !== undefined));
  return node;
}
const button = (text, onclick, className = 'quiet', label) => {
  const b = el('button', { textContent: text, type: 'button', className, onclick });
  if (label) b.setAttribute('aria-label', label);
  return b;
};
const field = (label, control) => el('label', {}, label, control);
const select = (options, value) => {
  const s = el('select', {}, options.map(([v, t]) => el('option', { value: v, textContent: t })));
  s.value = String(value);
  return s;
};
const number = (value) => el('input', { type: 'text', inputMode: 'decimal', value: value ?? '' });
const num = (input) => (input.value.trim() === '' ? undefined : Number(input.value.trim().replace(',', '.')));

let api;
let date = localDate();
let state = { entries: [], foods: [], meals: [], burns: [], targets: null, profile: null };
let generic = null;
const mealNow = () => { const h = new Date().getHours(); return h < 11 ? 'Breakfast' : h < 15 ? 'Lunch' : h < 21 && h >= 17 ? 'Dinner' : 'Snacks'; };
let meal = mealNow();

async function load() {
  const [entries, foods, meals, burns, targets, profile] = await Promise.all([...store.DATA_STORES.map(store.all), store.get('targets'), store.get('profile')]);
  // Profiles saved before goal weight existed have no goalLb and wait for the form.
  state = {
    entries: entries.map((e) => d.fillItem(e, details)), foods: foods.map((f) => d.fillFood(f, details)),
    meals: meals.map((m) => ({ ...m, items: m.items.map((i) => d.fillItem(i, details)) })),
    burns, targets, profile: profile?.goalLb ? profile : null,
  };
}

// ---- FatSecret foods: details live in memory and the 'short' store, for under 24 hours ----
const details = new Map();
async function loadDetails() {
  details.clear();
  asked.clear();
  for (const row of await store.all('short')) {
    if (Date.now() - row.at < d.SHORT_LIFE) details.set(row.id, { ...row.food, at: row.at }); else await store.remove('short', row.id);
  }
}
async function fetchDetails(ids) {
  for (let i = 0; i < ids.length; i += 20) {
    const { foods } = await api('/foods?ids=' + ids.slice(i, i + 20).map((id) => id.slice(3)).join(','));
    const at = Date.now();
    const rows = foods.map(d.fromFatSecret).filter(Boolean).map((food) => ({ id: food.id, at, food }));
    if (rows.length) await store.put('short', ...rows);
    rows.forEach((r) => details.set(r.id, { ...r.food, at }));
  }
}
const stale = (foods) => [...new Set(foods.filter((f) => d.isRemote(f) && !(Date.now() - (details.get(f.id)?.at || 0) < d.SHORT_LIFE)).map((f) => f.id))];
// Refreshes what's on screen: this day, recents, favorites and saved meals.
let filling = false;
async function fill(everything) {
  const foods = everything ? state.entries.map((e) => e.food) : [...dayEntries().map((e) => e.food), ...d.recents(state.entries).map((e) => e.food), ...state.foods, ...state.meals.flatMap((m) => m.items.map((i) => i.food))];
  const ids = stale(foods);
  if (!ids.length || (filling && !everything)) return;
  filling = true;
  try { await fetchDetails(ids); await load(); drawDay(); drawFinder(); } finally { filling = false; }
}
const quietFill = () => fill().catch(() => {});
// Saving always goes through here, so FatSecret names and numbers never reach permanent storage.
const put = (name, ...rows) => store.put(name, ...rows.map((r) => (name === 'entries' ? d.stripItem(r) : name === 'foods' ? d.stripFood(r) : { ...r, items: r.items.map(d.stripItem) })));
async function changed() {
  await store.set('dirty', Date.now());
  await load();
  drawDay();
  drawFinder();
}

export function updateReady() {
  $('update').hidden = false;
  $('update').querySelector('button').onclick = () => location.reload();
}

let toastTimer;
function toast(text, undo) {
  const t = $('toast');
  t.replaceChildren(el('span', text), ...(undo ? [button('Undo', async () => { t.hidden = true; await undo(); })] : []));
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 5000);
}

function sheet(title, ...content) {
  const box = $('sheet');
  box.replaceChildren(el('h2', {}, title, button('Close', () => box.close())), ...content.flat());
  if (!box.open) box.showModal();
  return box;
}

// ---- Today ----
const dayEntries = (day = date) => state.entries.filter((e) => e.date === day).sort((a, b) => a.at - b.at);
const shift = (day, by) => { const [y, m, dd] = day.split('-').map(Number); return localDate(new Date(y, m - 1, dd + by)); };
const kcalText = (n) => (n.kcal === undefined ? '? cal' : `${Math.round(n.kcal)} cal`);

const MACROS = [['protein', 'Protein', 4], ['carbs', 'Carbs', 4], ['fat', 'Fat', 9]];
const svg = (tag, attrs, ...kids) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...kids);
  return node;
};

// The plate: its rim fills with the day's calories, coloured by where they came from.
function plate(sum, target) {
  const eaten = sum.kcal || 0;
  const full = Math.max(target || eaten || 1, eaten);
  const parts = MACROS.map(([k, , per]) => [k, (sum[k] || 0) * per]);
  const known = parts.reduce((t, [, v]) => t + v, 0);
  // Label rounding can push macro calories past the total, so shrink them to fit it.
  const fit = known > eaten && known ? eaten / known : 1;
  const segments = [...parts.map(([k, v]) => [k, v * fit]), ['other', Math.max(0, eaten - known * fit)]];
  let from = 0;
  const arcs = segments.filter(([, v]) => v > 0).map(([k, v]) => {
    const size = (v / full) * 100;
    const arc = svg('circle', { class: `arc ${k}`, cx: 60, cy: 60, r: 52, pathLength: 100, 'stroke-dasharray': `${size} ${100 - size}`, 'stroke-dashoffset': -from });
    from += size;
    return arc;
  });
  return svg('svg', { viewBox: '0 0 120 120', 'aria-hidden': 'true' }, svg('circle', { class: 'rim', cx: 60, cy: 60, r: 52 }), svg('circle', { class: 'well', cx: 60, cy: 60, r: 41 }), ...arcs);
}

const bar = (k, value, target) => el('progress', { className: k, max: target || 1, value: target ? Math.min(value || 0, target) : 0 });
const whole = (n) => Math.round(n || 0).toLocaleString();

function hero(sum, partial, t) {
  const eaten = Math.round(sum.kcal || 0);
  const left = t.kcal ? Math.round(t.kcal) - eaten : null;
  const about = partial.has('kcal') ? 'at least ' : '';
  return [
    el('div', { className: 'plate' }, plate(sum, t.kcal), el('div', { className: 'count' },
      el('strong', left === null ? whole(eaten) : whole(Math.abs(left))),
      el('span', left === null ? 'eaten' : left < 0 ? 'over' : 'left'))),
    el('p', { className: 'eaten', textContent: t.kcal ? `${about}${whole(eaten)} eaten of ${whole(t.kcal)}` : `${about}${whole(eaten)} calories today` }),
    el('div', { className: 'macros' }, MACROS.map(([k, label]) => el('div', {},
      el('span', label), el('strong', partial.has(k) && !(k in sum) ? 'not listed' : `${partial.has(k) ? '≥' : ''}${whole(sum[k])}${t[k] ? ` / ${Math.round(t[k])}` : ''} g`), bar(k, sum[k], t[k])))),
    el('details', {}, el('summary', 'All nutrients'), el('div', { className: 'grid' }, d.NUTRIENTS.filter(([k]) => !['kcal', 'protein', 'carbs', 'fat', 'water'].includes(k)).map(([k, label, unit]) => el('div', {},
      el('span', label), el('strong', k in sum ? `${partial.has(k) ? '≥' : ''}${whole(sum[k])}${t[k] ? ` / ${Math.round(t[k])}` : ''} ${unit}` : 'not listed'), t[k] ? bar('other', sum[k], t[k]) : null))),
    partial.size ? el('p', { className: 'small', textContent: '≥ means some food didn’t list that nutrient, so the real total is higher.' }) : null),
    t.kcal ? null : button('Set your targets', () => showTab('more'), ''),
  ].filter(Boolean);
}

const burnFor = (day) => state.burns.find((b) => b.id === day);
const targetsFor = (day) => d.dayTargets(state.targets, state.profile, burnFor(day));
const row = (label, value, note) => el('div', { className: 'line' }, el('span', {}, label, note ? el('span', { className: 'small', textContent: note }) : null), el('span', value));

function drawBurn() {
  const p = state.profile;
  const burn = burnFor(date);
  const head = el('div', { className: 'pair' });
  const refresh = button('Sync', () => sync(true), 'quiet');
  if (!p) {
    head.append(el('h2', {}, 'Burned', el('span', { className: 'small', textContent: burn?.active == null ? 'Add your goal weight to see this' : `${whole(burn.active)} active cal · ${whole(burn.steps)} steps` })), button('Set up', () => showTab('more'), ''));
    $('burn').replaceChildren(head);
    return;
  }
  const e = d.energy(p, burn);
  const plan = d.plan(p);
  const t = targetsFor(date);
  const synced = burn ? `${burn.steps == null ? '' : whole(burn.steps) + ' steps · '}synced ${new Date(burn.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Not synced for this day';
  head.append(el('h2', {}, `Burned ${whole(e.total)} cal`, el('span', { className: 'small', textContent: synced })), refresh);
  const signed = (n) => `${n < 0 ? '−' : '+'}${whole(Math.abs(n))}`;
  const base = state.targets?.auto && !plan.error ? [row('Maintenance', whole(plan.maintain), 'resting + baseline'), row(plan.change < 0 ? 'Deficit' : 'Surplus', signed(plan.change), `${d.round(Math.abs(plan.change) / 50) / 10} lb a week`)] : state.targets ? [row('Your own target', whole(state.targets.kcal))] : [];
  const floorNote = state.targets?.auto && plan.change < 0 && t.kcal === plan.floor ? row('Raised to the safe minimum', whole(plan.floor)) : null;
  $('burn').replaceChildren(head, el('details', {}, el('summary', 'How this adds up'),
    row('Resting (BMR)', whole(e.bmr)),
    row('Baseline activity left', whole(e.adjusted), `${whole(e.baseline)} at the start of the day`),
    row('Activity from Google Health', whole(e.tracker), 'outside workouts'),
    row('Workouts', whole(e.exercise), (burn?.workouts || []).map((w) => `${w.name}, ${w.minutes} min`).join(' · ')),
    row('Total burned', whole(e.total)),
    state.targets ? el('div', { className: 'sum' }, ...base, p.addBurned ? row('Burned above baseline', signed(e.above)) : null, floorNote, row('Target for this day', whole(t.kcal))) : null));
}

// Brings in the shown day, yesterday and today. Asks Google at most every 10 minutes unless tapped.
let syncing = false;
export async function sync(asked) {
  if (syncing || (!asked && Date.now() - ((await store.get('syncAt')) || 0) < 600000)) return;
  if (!asked && !((await store.get('url')) && (await store.get('code')))) return;
  syncing = true;
  const say = (text, bad) => { $('out-steps').textContent = text; $('out-steps').classList.toggle('bad', !!bad); $('dot-steps').className = `dot ${bad ? 'bad' : 'ok'}`; };
  try {
    const today = localDate();
    const reads = [api(`/activity?from=${shift(today, -1)}&days=2`)];
    if (asked && date < shift(today, -1)) reads.push(api(`/activity?from=${date}&days=1`));
    const days = (await Promise.all(reads)).flatMap((r) => r.days).filter((x) => x.active !== null || x.steps !== null || x.workouts.length);
    const at = Date.now();
    if (days.length) await store.put('burns', ...days.map(({ date: id, ...rest }) => ({ id, at, ...rest })));
    await store.set('syncAt', at);
    await changed();
    const now = burnFor(today);
    say(now ? `Today: ${now.steps == null ? '?' : whole(now.steps)} steps, ${now.active == null ? '?' : whole(now.active)} active calories.` : 'Connected, but nothing for today yet. Open the Google Health app to sync your Fitbit, then try again.');
    if (asked) toast('Synced with Google Health.');
  } catch (e) {
    say(e.message, true);
    if (asked || e.needsSignIn) toast(e.needsSignIn ? 'Google needs you to sign in again. Go to More, Google Health.' : e.message);
  } finally { syncing = false; }
}

function drawWeek() {
  const logged = new Set(state.entries.map((e) => e.date));
  const [y, m, dd] = date.split('-').map(Number);
  const first = shift(date, -new Date(y, m - 1, dd).getDay());
  $('week').replaceChildren(...[0, 1, 2, 3, 4, 5, 6].map((i) => {
    const day = shift(first, i);
    const at = new Date(`${day}T12:00:00`);
    const b = button('', () => { date = day; drawDay(); }, `day${logged.has(day) ? ' logged' : ''}`, `${at.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}${logged.has(day) ? ', logged' : ''}`);
    b.append(el('span', at.toLocaleDateString(undefined, { weekday: 'narrow' })), el('strong', String(at.getDate())));
    if (day === date) b.setAttribute('aria-current', 'date');
    return b;
  }));
}

function drawDay() {
  const list = dayEntries();
  const { sum, partial } = d.totals(list);
  const t = targetsFor(date) || {};
  const today = localDate();
  $('date').value = date;
  $('day-name').textContent = date === today ? 'Today' : date === shift(today, -1) ? 'Yesterday' : new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  drawWeek();
  $('summary').replaceChildren(...hero(sum, partial, t));
  drawBurn();
  $('credit').replaceChildren(...(list.some((e) => d.isRemote(e.food)) ? [credit()] : []));
  quietFill();
  $('water').textContent = `${Math.round(sum.water || 0)}${t.water ? ` of ${Math.round(t.water)}` : ''} fl oz`;

  $('meals').replaceChildren(...d.MEALS.map((name) => {
    const items = list.filter((e) => e.meal === name);
    const total = d.totals(items);
    return el('section', { className: 'meal' },
      el('div', { className: 'pair' },
        el('h2', {}, name, el('span', { className: 'small', textContent: items.length ? `${total.partial.has('kcal') ? 'at least ' : ''}${whole(total.sum.kcal)} cal${total.sum.protein === undefined ? '' : ` · ${total.partial.has('protein') ? '≥' : ''}${whole(total.sum.protein)} g protein`}` : 'Nothing yet' })),
        button('⋯', () => mealMenu(name, items), 'round quiet', `More for ${name}`),
        button('+', () => { meal = name; showTab('add'); }, 'round', `Add to ${name}`)),
      items.map((e) => el('button', { type: 'button', className: 'item', onclick: () => editEntry(e) },
        el('span', {}, e.food.name, el('span', { className: 'small', textContent: `${d.amountText(e)} · ${e.food.source}` })),
        el('span', kcalText(d.entryNutrients(e))))));
  }));
}

function mealMenu(name, items) {
  sheet(name, el('div', { className: 'stack' }, button('Copy from another day', () => copyFrom(name)), items.length ? button('Save as a meal', () => saveMeal(items)) : null));
}

function copyFrom(name) {
  const from = el('input', { type: 'date', value: shift(date, -1) });
  const go = async () => {
    const found = dayEntries(from.value).filter((e) => (name ? e.meal === name : e.meal !== 'Water'));
    if (!found.length) { toast('Nothing logged there on that day.'); return; }
    const copies = d.copyEntries(found, date, name);
    await put('entries', ...copies);
    $('sheet').close();
    await changed();
    toast(`Copied ${copies.length}.`, async () => { for (const c of copies) await store.remove('entries', c.id); await changed(); });
  };
  sheet(name ? `Copy ${name}` : 'Copy a whole day', field('From', from), button('Copy', go, ''));
}

function saveMeal(items) {
  const name = el('input', { value: '' });
  sheet('Save meal', field('Name', name), button('Save', async () => {
    if (!name.value.trim()) return;
    await put('meals', { id: crypto.randomUUID(), name: name.value.trim(), items: items.map(({ food, unit, qty, serving }) => ({ food, unit, qty, serving })) });
    $('sheet').close();
    await changed();
    toast('Meal saved. Find it under Add.');
  }, ''));
}

async function log(food, unit, qty, inMeal = meal, serving) {
  const entry = { ...d.makeEntry(food, unit, qty, date, inMeal), serving };
  await put('entries', entry);
  await changed();
  toast(`Added ${food.name} to ${inMeal}.`, async () => { await store.remove('entries', entry.id); await changed(); });
  return entry;
}

// Amount sheet, used for a new entry and for editing one.
function amountSheet(food, { unit = 0, qty, inMeal = meal, title = 'Add food', replacing, save, extra = [] }) {
  // Grams are always offered. If the weight isn't known yet, picking grams asks for it once.
  const base = food;
  const needsWeight = food.id !== 'water' && d.gramUnit(food) < 0;
  const gramsAt = needsWeight ? food.servings.length : d.gramUnit(food);
  const unitBox = select([...food.servings.map((s, i) => [i, s.label]), ...(needsWeight ? [[gramsAt, 'g']] : [])], unit);
  const qtyBox = number(d.round(qty ?? (food.servings[unit].label === 'g' ? 100 : 1)));
  if (qty) qtyBox.value = Math.round(qty * 100) / 100;
  const weighBox = number();
  const weigh = field(`How many grams is ${/^\d/.test(food.servings[0].label) ? '' : '1 '}${food.servings[0].label}?`, weighBox);
  weigh.hidden = true;
  let lastUnit = unit;
  const mealBox = select(d.MEALS.map((m) => [m, m]), d.MEALS.includes(inMeal) ? inMeal : mealNow());
  const preview = el('div', { className: 'preview' });
  const draw = () => {
    const n = d.scale(food.nutrients, (num(qtyBox) || 0) * (food.servings[unitBox.value]?.factor ?? NaN));
    if (!food.servings[unitBox.value]) { preview.replaceChildren(el('span', 'Enter the weight below to use grams.')); return; }
const day = d.totals(dayEntries().filter((e) => e.id !== replacing)).sum.kcal || 0;
    const target = targetsFor(date)?.kcal;
    const left = target && n.kcal !== undefined ? Math.round(target - day - n.kcal) : null;
    preview.replaceChildren(el('strong', n.kcal === undefined ? 'Calories not listed' : `${whole(n.kcal)} cal`),
      ...(left === null ? [] : [el('span', left < 0 ? `${whole(-left)} over for the day` : `leaves ${whole(left)} for the day`)]),
      el('div', { className: 'macros' }, MACROS.map(([k, label]) => el('div', { className: k }, el('span', label), el('strong', k in n ? `${whole(n[k])} g` : 'not listed')))));
  };
  // Switching to grams keeps the same amount of food; switching back starts at one.
  const pick = () => {
    const to = Number(unitBox.value);
    const g = d.gramUnit(food);
    weigh.hidden = !(needsWeight && to >= base.servings.length);
    if (to === gramsAt && lastUnit !== gramsAt && g >= 0) qtyBox.value = Math.round(d.itemGrams({ food, unit: lastUnit, qty: num(qtyBox) || 1 }));
    else if (to !== gramsAt) qtyBox.value = 1;
    if (to !== gramsAt || g >= 0) lastUnit = to;
    draw();
    if (!weigh.hidden && !weighBox.value) weighBox.focus();
  };
  unitBox.onchange = pick;
  weighBox.oninput = () => {
    food = d.withGrams(base, num(weighBox));
    if (d.gramUnit(food) >= 0) { qtyBox.value = Math.round(num(weighBox)); lastUnit = gramsAt; }
    draw();
  };
  qtyBox.oninput = draw;
  draw();
  const sizes = el('div', { className: 'row' }, [0.5, 1, 1.5, 2].map((x) => button(`${x}×`, () => {
    const now = food.servings[unitBox.value];
    qtyBox.value = x * (now?.label === 'g' ? 100 : 1);
    draw();
  })), food.id === 'water' ? null : button('Grams', () => { unitBox.value = String(gramsAt); pick(); if (weigh.hidden || weighBox.value) qtyBox.select(); }));
  sheet(title, el('p', {}, el('strong', food.name), el('span', { className: 'small', textContent: food.source })),
    preview, el('div', { className: 'pair' }, field('Amount', qtyBox), field('Unit', unitBox)), weigh, sizes, field('Meal', mealBox),
    el('div', { className: 'row' }, button('Save', async () => {
      const q = num(qtyBox);
      if (!food.servings[unitBox.value]) { weighBox.focus(); return; }
      if (!(q > 0 && q < 100000)) { qtyBox.focus(); return; }
      $('sheet').close();
      // Remember a newly entered weight for next time.
      const saved = food !== base && state.foods.find((f) => f.id === food.id);
      if (saved) await put('foods', { ...saved, servings: food.servings, weight: food.weight });
      await save(Number(unitBox.value), q, mealBox.value, food);
    }, ''), extra));
}

async function ready(food) {
  if (!d.isRemote(food) || !stale([food]).length) return food;
  toast('Getting the details…');
  try { await fetchDetails([food.id]); await load(); } catch (e) { toast(e.message); return null; }
  $('toast').hidden = true;
  if (!details.has(food.id)) { toast('fatsecret has no details for that one.'); return null; }
  return d.fillFood(food, details);
}

export async function addFood(asked, onDone) {
  const food = await ready(asked);
  if (!food) return;
  const last = d.recents(state.entries, 1000).find((e) => e.food.id === food.id);
  const fav = state.foods.find((f) => f.id === food.id)?.favorite;
  amountSheet(food, {
    unit: last && food.servings[last.unit] ? last.unit : 0,
    qty: last && food.servings[last.unit] ? last.qty : undefined,
    save: async (unit, qty, m, weighed) => { meal = m; await log(weighed, unit, qty, m); onDone?.(); },
    extra: [button(fav ? 'Remove favorite' : 'Add to favorites', async (e) => {
      const saved = state.foods.find((f) => f.id === food.id) || food;
      const on = !saved.favorite;
      await put('foods', { ...saved, favorite: on });
      e.target.textContent = on ? 'Remove favorite' : 'Add to favorites';
      await changed();
    })],
  });
}

async function editEntry(asked) {
  const food = await ready(asked.food);
  if (!food) { deleteOnly(asked); return; }
  const e = asked.food === food ? asked : state.entries.find((x) => x.id === asked.id);
  if (!e) return;
  const isWater = e.meal === 'Water';
  amountSheet(e.food, {
    unit: e.unit, qty: e.qty, inMeal: e.meal, title: 'Edit', replacing: e.id,
    save: async (unit, qty, m, food) => { await put('entries', { ...e, food, unit, qty, meal: isWater ? 'Water' : m }); await changed(); },
    extra: [button('Delete', async () => {
      await store.remove('entries', e.id);
      $('sheet').close();
      await changed();
      toast('Deleted.', async () => { await put('entries', e); await changed(); });
    }, 'danger')],
  });
}

// With no connection, a restaurant food can still be removed.
function deleteOnly(e) {
  sheet(e.food.name, el('p', { className: 'small', textContent: 'Its details need a connection. You can still delete it.' }), button('Delete', async () => {
    await store.remove('entries', e.id);
    $('sheet').close();
    await changed();
  }, 'danger'));
}

async function addWater(ounces) {
  const water = { id: 'water', name: 'Water', source: 'Logged by you', nutrients: { water: 1 }, servings: [{ label: 'fl oz', factor: 1 }] };
  await log(water, 0, ounces, 'Water');
}
function undoWater() {
  const last = dayEntries().filter((e) => e.meal === 'Water').pop();
  if (last) store.remove('entries', last.id).then(changed);
}

// ---- Add ----
let tab = 'recent';
async function genericFoods() {
  if (generic) return generic;
  try {
    const res = await fetch('data/generic.json');
    if (!res.ok) throw new Error();
    generic = (await res.json()).map(d.fromGeneric);
  } catch { return []; }
  return generic;
}

const perServing = (food) => (food.nutrients.kcal === undefined || food.waiting ? '' : `${whole(food.nutrients.kcal * food.servings[0].factor * (food.servings[0].label === 'g' ? 100 : 1))} cal, ${food.servings[0].label === 'g' ? '100 g' : food.servings[0].label}`);
function foodRow(food, detail, quick) {
  return el('div', { className: 'pair' },
    el('button', { type: 'button', className: 'item', onclick: () => addFood(food) }, el('span', {}, food.name, el('span', { className: 'small', textContent: detail || [perServing(food), food.source].filter(Boolean).join(' · ') }))),
    quick ? button('+', quick, 'round', `Add ${food.name} again`) : null);
}

const credit = () => el('p', { className: 'small' }, el('a', { href: 'https://platform.fatsecret.com', rel: 'noreferrer', textContent: 'Powered by fatsecret Platform API' }));
const asked = new Map();
// Restaurant mode points the same search box at restaurants only, or at one chain.
let dining = false;
let chain = null;

// Online foods, looked up once you pause typing.
async function searchOnline(q, run, box, others) {
  const say = (text) => box.replaceChildren(el('p', { className: 'small', textContent: text }));
  const query = [chain, q].filter(Boolean).join(' ');
  if (query.length < 3) { say(dining ? '' : others ? '' : 'Keep typing to search restaurants and brands.'); return; }
  if (!((await store.get('url')) && (await store.get('code')))) { say('Connect your helper in More to search restaurants too.'); return; }
  if (!asked.has(query)) {
    await new Promise((ok) => { setTimeout(ok, q ? 500 : 0); });
    if (run !== finderRun) return;
    try { asked.set(query, (await api(`/restaurant?q=${encodeURIComponent(query)}${chain ? '&many' : ''}`)).foods); } catch (e) {
      if (run === finderRun) say(`Restaurant search didn’t work. ${e.message}`);
      return;
    }
  }
  if (run !== finderRun) return;
  const all = asked.get(query);
  const found = chain ? all.filter((f) => d.sameChain(f.brand_name, chain)) : dining ? all.filter((f) => f.food_type === 'Brand') : all;
  if (!found.length) {
    say(chain ? `fatsecret has nothing for ${chain}${q ? ` matching “${q}”` : ''}. Try other words, a photo, or My own.` : others ? 'No restaurant or brand matches.' : 'No matches. Scan its barcode, or tap My own.');
    return;
  }
  box.replaceChildren(el('h2', chain || (dining ? 'Restaurants and brands' : 'Restaurants, brands and more')), ...found.map((f) => {
    const kcal = /Calories: ([\d.]+)/.exec(f.food_description)?.[1];
    const per = /^Per (.+?) - /.exec(f.food_description)?.[1];
    const name = chain ? f.food_name : [f.brand_name, f.food_name].filter(Boolean).join(' · ');
    return foodRow({ id: 'fs-' + f.food_id, name, typed: query, source: 'fatsecret' }, kcal ? `${whole(Number(kcal))} cal, ${per}` : 'fatsecret');
  }), credit());
}

async function drawChains() {
  const box = $('tool-restaurant');
  $('find').placeholder = chain ? `Search ${chain}` : dining ? 'Search restaurants' : 'Search foods and restaurants';
  if (chain) {
    box.replaceChildren(el('div', { className: 'pair' }, el('h2', chain), button('Change', () => pickChain(null))));
    return;
  }
  const mine = (await store.get('chains')) || [];
  const names = [...mine, ...d.CHAINS.filter((c) => !mine.some((m) => m.toLowerCase() === c.toLowerCase()))];
  box.replaceChildren(el('div', { className: 'chips' }, names.map((c) => button(c, () => pickChain(c), 'chip')), button('Other…', otherChain, 'chip')));
}
async function pickChain(name) {
  chain = name;
  $('find').value = '';
  // The ones you use move to the front.
  if (name) await store.set('chains', [name, ...((await store.get('chains')) || []).filter((c) => c !== name)].slice(0, 30));
  await drawChains();
  drawFinder();
}
function otherChain() {
  const name = el('input');
  sheet('Another restaurant', field('Name', name), button('Show its menu', () => {
    const typed = name.value.trim().slice(0, 40);
    if (typed.length < 2) return;
    $('sheet').close();
    pickChain(typed);
  }, ''));
}

let finderRun = 0;
async function drawFinder() {
  const run = ++finderRun;
  const q = $('find').value.trim();
  const out = $('results');
  for (const b of $('meal-pick').children) b.setAttribute('aria-pressed', String(b.textContent === meal));
  for (const b of $('tabs').children) b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
  const repeat = d.recents(state.entries);
  $('tabs').hidden = dining || !!q;
  if (dining) {
    const box = el('div', {}, el('p', { className: 'small', textContent: chain || q ? 'Searching…' : 'Pick a restaurant, or type a dish in the search box.' }));
    out.replaceChildren(box);
    if (chain || q) await searchOnline(q, run, box, 0);
    return;
  }
  if (q) {
    const mine = d.search(state.foods, q);
    const seen = new Set(mine.map((f) => f.id));
    const past = d.search(repeat.map((e) => e.food), q).filter((f) => !seen.has(f.id));
    const usda = d.search(await genericFoods(), q);
    if (run !== finderRun) return;
    const rows = [...mine, ...past].map((f) => foodRow(f));
    const basics = el('div', {}, usda.slice(0, 4).map((f) => foodRow(f)));
    if (usda.length > 4) basics.append(button('More basic foods', () => basics.replaceChildren(...usda.map((f) => foodRow(f))), 'quiet wide'));
    const brands = el('div', {}, el('p', { className: 'small', textContent: 'Searching restaurants and brands…' }));
    out.replaceChildren(...rows, basics, ...(generic ? [] : [el('p', { className: 'small', textContent: 'The basic food list couldn’t load.' })]), brands);
    await searchOnline(q, run, brands, rows.length + usda.length);
    return;
  }
  let rows;
  if (tab === 'recent') {
    rows = repeat.map((e) => foodRow(e.food, `${d.amountText(e)} · ${kcalText(d.entryNutrients(e))}`, () => log(e.food, e.unit, e.qty, meal, e.serving)));
  } else if (tab === 'favorites') {
    rows = state.foods.filter((f) => f.favorite).map((f) => foodRow(f));
  } else if (tab === 'mine') {
    rows = state.foods.filter((f) => f.source.startsWith('My ')).map((f) => foodRow(f));
  } else {
    rows = state.meals.map((m) => el('div', { className: 'pair' },
      el('button', { type: 'button', className: 'item', onclick: () => mealSheet(m) }, el('span', {}, m.name, el('span', { className: 'small', textContent: `${m.items.length} foods` }))),
      button('+', () => logMeal(m), 'round', `Add ${m.name}`)));
  }
  out.replaceChildren(...(rows.length ? rows : [el('p', { className: 'small', textContent: 'Nothing here yet.' })]));
}

async function logMeal(m) {
  const now = Date.now();
  const copies = m.items.map((i, n) => ({ ...d.makeEntry(i.food, i.unit, i.qty, date, meal, crypto.randomUUID(), now + n), serving: i.serving }));
  await put('entries', ...copies);
  await changed();
  toast(`Added ${m.name} to ${meal}.`, async () => { for (const c of copies) await store.remove('entries', c.id); await changed(); });
}
function mealSheet(m) {
  sheet(m.name, el('ul', {}, m.items.map((i) => el('li', `${i.food.name}, ${d.amountText(i)}`))),
    el('div', { className: 'row' }, button(`Add to ${meal}`, async () => { $('sheet').close(); await logMeal(m); }, ''),
      button('Delete meal', async () => { if (!confirm('Delete this saved meal?')) return; await store.remove('meals', m.id); $('sheet').close(); await changed(); }, 'danger')));
}

// Your own food, entered from a label or a menu.
export function newFood(barcodeId) {
  const name = el('input');
  const serving = el('input', { value: '1 serving' });
  const weight = number();
  const boxes = d.NUTRIENTS.filter(([k]) => k !== 'water').map(([k, label, unit]) => [k, number(), label + (unit ? ` (${unit})` : '')]);
  const error = el('p', { className: 'small' });
  sheet('New food', field('Name', name), field('Serving', serving), field('Serving weight in grams', weight),
    el('p', { className: 'small', textContent: 'Per serving. Leave blank anything you don’t know.' }),
    boxes.slice(0, 4).map(([, box, label]) => field(label, box)),
    el('details', {}, el('summary', 'More nutrients'), boxes.slice(4).map(([, box, label]) => field(label, box))),
    error,
    button('Save food', async () => {
      const nutrients = d.clean(Object.fromEntries(boxes.map(([k, box]) => [k, num(box)])));
      if (!name.value.trim() || nutrients.kcal === undefined) { error.textContent = 'A name and calories are needed.'; return; }
      const food = d.withGrams({ id: barcodeId || 'mine-' + crypto.randomUUID(), name: name.value.trim(), source: 'My food', nutrients, servings: [{ label: serving.value.trim() || 'serving', factor: 1 }] }, num(weight));
      await put('foods', food);
      await changed();
      addFood(food);
    }, ''));
}

async function newRecipe() {
  const items = [];
  const name = el('input');
  const portions = number(4);
  const cooked = number();
  const find = el('input', { type: 'search' });
  const picks = el('div');
  const chosen = el('div');
  const grams = () => chosen.replaceChildren(...items.map((item, i) => {
    const qty = number(item.qty);
    qty.oninput = () => { item.qty = num(qty) || 0; };
    return el('div', { className: 'pair' }, field(`${item.food.name} (${item.food.servings[item.unit].label})`, qty), button('Remove', () => { items.splice(i, 1); grams(); }));
  }));
  find.oninput = async () => {
    const pool = [...new Map([...state.foods, ...d.recents(state.entries).map((e) => e.food), ...await genericFoods()].filter((f) => !d.isRemote(f)).map((f) => [f.id, f])).values()];
    picks.replaceChildren(...d.search(pool, find.value, 6).map((f) => el('button', { type: 'button', className: 'item', onclick: () => {
      items.push({ food: f, unit: 0, qty: f.servings[0].label === 'g' ? 100 : 1 });
      find.value = '';
      picks.replaceChildren();
      grams();
    } }, el('span', f.name))));
  };
  const error = el('p', { className: 'small' });
  sheet('New recipe', field('Name', name), field('Servings it makes', portions), field('Add an ingredient', find), picks, chosen, field('Finished weight in grams', cooked),
    el('p', { className: 'small', textContent: 'Weigh the cooked dish if you can. Left blank, it uses the ingredients’ total.' }), error,
    button('Save recipe', async () => {
      const n = num(portions);
      if (!name.value.trim() || !items.length || !(n > 0) || items.some((i) => !(i.qty > 0))) { error.textContent = 'Name it, add ingredients with amounts, and say how many servings.'; return; }
      const food = d.recipeFood('recipe-' + crypto.randomUUID(), name.value.trim(), items, n, num(cooked));
      await put('foods', food);
      await changed();
      addFood(food);
    }, ''));
}

// ---- Targets ----
async function drawProfile() {
  const p = { sex: 'male', rateLb: 1, addBurned: true, ...(await store.get('profile')) };
  // Older versions stored the full multiplier (1.2) rather than the share above resting (0.2).
  if (!d.ACTIVITY.some(([v]) => v === p.activity)) p.activity = { 1.375: 0.375, 1.55: 0.5, 1.725: 0.9 }[p.activity] ?? 0.2;
  const sex = select([['male', 'Male'], ['female', 'Female']], p.sex);
  const age = number(p.age);
  const feet = number(p.heightIn ? Math.floor(p.heightIn / 12) : '');
  const inches = number(p.heightIn ? d.round(p.heightIn % 12) : '');
  const weight = number(p.weightLb);
  const goal = number(p.goalLb);
  const rate = select(d.RATES.map((r) => [r, r ? `${r} lb a week (${whole(r * 500)} cal a day)` : 'Maintain']), p.rateLb);
  const activity = select(d.ACTIVITY, p.activity);
  const add = el('input', { type: 'checkbox', checked: p.addBurned });
  const out = el('div', { className: 'out' });
  const edit = el('div');
  let suggested = null;
  const showEdit = (t) => {
    const boxes = [['kcal', 'Calories'], ['protein', 'Protein (g)'], ['carbs', 'Carbs (g)'], ['fat', 'Fat (g)'], ['fiber', 'Fiber (g)'], ['sodium', 'Sodium limit (mg)'], ['water', 'Water (fl oz)']].map(([k, label]) => [k, number(t[k]), label]);
    edit.replaceChildren(el('div', { className: 'grid' }, boxes.map(([, box, label]) => field(label, box))), button('Use these targets', async () => {
      const chosen = d.clean(Object.fromEntries(boxes.map(([k, box]) => [k, num(box)])));
      const floor = d.calorieFloor(sex.value);
      if (chosen.kcal !== undefined && chosen.kcal < floor) { out.textContent = `I won't set a target under ${floor} calories. Below that needs a doctor's supervision.`; return; }
      // Left as suggested, calories keep following the plan. A typed number stays fixed.
      const from = suggested || (state.targets?.auto ? state.targets : null);
      chosen.auto = !!from && chosen.kcal === from.kcal;
      if (suggested) await store.set('profile', suggested.profile);
      await store.set('targets', chosen);
      await changed();
      await drawProfile();
      toast('Targets saved.');
    }, ''));
  };
  if (state.targets) showEdit(state.targets);
  else edit.replaceChildren(el('p', { className: 'small', textContent: 'Fill in “About you” for a suggestion.' }));
  const about = el('details', { open: !state.targets || !state.profile }, el('summary', 'About you'), field('Sex (used by the estimate)', sex), field('Age', age), el('div', { className: 'pair' }, field('Height, ft', feet), field('in', inches)),
    el('div', { className: 'pair' }, field('Weight, lb', weight), field('Goal weight, lb', goal)), field('Weight change', rate), field('Baseline activity', activity),
    el('label', { className: 'check' }, add, el('span', 'Add calories burned above baseline to my target')),
    el('p', { className: 'small', textContent: 'Trackers often overestimate calories burned. If your weight stalls, turn this off.' }),
    button('Work out my target', () => {
      const profile = { sex: sex.value, age: num(age), heightIn: (num(feet) || 0) * 12 + (num(inches) || 0), weightLb: num(weight), goalLb: num(goal), rateLb: Number(rate.value), activity: Number(activity.value), addBurned: add.checked };
      const r = d.plan(profile);
      if (r.error) { out.textContent = r.error; return; }
      suggested = { kcal: r.targets.kcal, profile };
      const done = r.weeks ? new Date(Date.now() + r.weeks * 7 * 86400000).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : null;
      out.replaceChildren(row('Resting (BMR)', whole(r.bmr)), row('Baseline activity', `+${whole(r.baseline)}`), r.change ? row(r.change < 0 ? 'Deficit' : 'Surplus', `${r.change < 0 ? '−' : '+'}${whole(Math.abs(r.change))}`) : '', row('Daily target', whole(r.targets.kcal)),
        el('p', { className: 'small', textContent: [done && `At this pace you’d reach ${profile.goalLb} lb around ${done}.`, r.slowed && 'I limited the pace to 1% of your weight a week.', r.floored && 'Held at the minimum safe level, so it will be slower than you picked.', 'These are estimates. Change anything below, then tap Use these targets.'].filter(Boolean).join(' ') }));
      showEdit(r.targets);
    }, ''));
  $('profile').replaceChildren(about, out, el('details', { open: true }, el('summary', 'Daily targets'), edit));
}

// ---- Backup ----
const payload = async () => {
  const data = {};
  for (const n of store.DATA_STORES) data[n] = await store.all(n);
  // The helper address and access code are deliberately left out.
  return { made: new Date().toISOString(), data, settings: { profile: await store.get('profile') || null, targets: await store.get('targets') || null, chains: await store.get('chains') || null } };
};
const note = (text, bad) => { $('out-backup').textContent = text; $('out-backup').classList.toggle('bad', !!bad); };

async function upload() {
  const lock = await store.get('backupKey');
  if (!lock) throw new Error('Set a backup passphrase first.');
  const started = Date.now();
  await api('/backup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: await seal(lock, await payload()) });
  await store.set('backupAt', started);
}
async function autoBackup() {
  const [lock, dirty, at] = await Promise.all(['backupKey', 'dirty', 'backupAt'].map(store.get));
  if (!lock || !dirty || dirty <= (at || 0) || Date.now() - (at || 0) < 6 * 3600000) return;
  try { await upload(); await drawBackup(); } catch { /* shown by the last-backup date */ }
}
async function drawBackup() {
  const [lock, at] = await Promise.all(['backupKey', 'backupAt'].map(store.get));
  $('backup-state').textContent = !lock ? 'Backups are off until you set a passphrase.' : at ? `Last backup to the helper: ${new Date(at).toLocaleString()}` : 'No backup in the helper yet.';
}

async function save(name, type, text) {
  const file = new File([text], name, { type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = el('a', { href: URL.createObjectURL(file), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function restore(text) {
  const found = await unseal(text, $('phrase').value);
  const count = found.data.entries.length;
  if (!confirm(`Replace everything in this app with the backup from ${new Date(found.made).toLocaleString()} (${count} diary entries)?`)) return;
  const settings = Object.fromEntries(Object.entries(found.settings || {}).filter(([k, v]) => ['profile', 'targets', 'chains'].includes(k) && v));
  await store.replaceAll(found.data, settings);
  await store.set('dirty', Date.now());
  await load();
  drawDay(); drawFinder(); await drawProfile();
  note(`Restored ${count} diary entries.`);
}

const guard = (fn) => async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  note('Working…');
  try { await fn(e); } catch (err) { note(err.message, true); } finally { b.disabled = false; }
};

function wireBackup() {
  $('set-phrase').onclick = guard(async () => {
    const phrase = $('phrase').value;
    if (phrase.length < 12) throw new Error('Use at least 12 characters. A few unrelated words work well.');
    if (phrase !== $('phrase2').value) throw new Error('The two passphrases don’t match.');
    await store.set('backupKey', await makeKey(phrase));
    await store.set('backupAt', 0);
    await drawBackup();
    $('phrase').value = $('phrase2').value = '';
    note('Passphrase set. Write it down: if it is lost, backups can never be opened.');
  });
  $('backup-now').onclick = guard(async () => { await upload(); await drawBackup(); note('Backed up.'); });
  $('backup-file').onclick = guard(async () => {
    const lock = await store.get('backupKey');
    if (!lock) throw new Error('Set a backup passphrase first.');
    await save(`plate-backup-${localDate()}.json`, 'application/json', await seal(lock, await payload()));
    note('');
  });
  $('csv').onclick = guard(async () => { await fill(true); await save(`plate-diary-${localDate()}.csv`, 'text/csv', d.toCsv(state.entries)); note(''); });
  $('restore-file').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    note('Working…');
    try { if (file.size > 20e6) throw new Error('That file is too big.'); await restore(await file.text()); } catch (err) { note(err.message, true); }
  };
  $('restore-helper').onclick = guard(async () => {
    const { backups } = await api('/backup');
    if (!backups.length) throw new Error('No backups in the helper yet.');
    note('');
    sheet('Restore', el('p', { className: 'small', textContent: 'Enter the passphrase in the box on the backup card first.' }),
      backups.map((b) => button(new Date(b.at).toLocaleString(), async () => {
        $('sheet').close();
        note('Working…');
        try { await restore(JSON.stringify(await api('/backup/' + b.id))); } catch (err) { note(err.message, true); }
      })));
  });
}

// ---- Screens ----
function openTool(name) {
  for (const b of $('tools').children) {
    const on = b.dataset.tool === name;
    b.setAttribute('aria-expanded', String(on));
    $('tool-' + b.dataset.tool).hidden = !on;
  }
  const was = dining;
  dining = name === 'restaurant';
  if (dining || was) { chain = null; drawChains(); drawFinder(); }
}

export function showTab(name) {
  for (const view of ['today', 'add', 'more']) {
    $('view-' + view).hidden = view !== name;
    $('nav-' + view).setAttribute('aria-current', view === name ? 'page' : 'false');
  }
  if (name === 'add') { openTool(null); drawFinder(); }
  scrollTo(0, 0);
}

export async function start(callHelper) {
  api = callHelper;
  await loadDetails();
  await load();
  for (const view of ['today', 'add', 'more']) $('nav-' + view).onclick = () => { if (view === 'add') meal = mealNow(); showTab(view); };
  $('date').onchange = (e) => { if (e.target.value) { date = e.target.value; drawDay(); } };
  $('prev').onclick = () => { date = shift(date, -1); drawDay(); };
  $('next').onclick = () => { date = shift(date, 1); drawDay(); };
  $('copy-day').onclick = () => copyFrom(null);
  $('water-8').onclick = () => addWater(8);
  $('water-16').onclick = () => addWater(16);
  $('water-undo').onclick = undoWater;
  $('meal-pick').replaceChildren(...d.MEALS.map((m) => button(m, () => { meal = m; drawFinder(); }, 'chip')));
  for (const b of $('tools').children) b.onclick = () => openTool(b.getAttribute('aria-expanded') === 'true' ? null : b.dataset.tool);
  $('find').oninput = () => drawFinder();
  for (const b of $('tabs').children) b.onclick = () => { tab = b.dataset.tab; $('find').value = ''; drawFinder(); };
  $('new-food').onclick = () => newFood();
  $('new-recipe').onclick = () => newRecipe();
  wireBackup();
  drawDay();
  await drawProfile();
  await drawBackup();
  // A new day starts a fresh page when the app comes back to the front.
  let today = localDate();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && localDate() !== today) { today = date = localDate(); meal = mealNow(); drawDay(); }
    if (!document.hidden) { sync(); loadDetails().then(load).then(quietFill).catch(() => {}); }
    autoBackup();
  });
  sync();
  autoBackup();
}
