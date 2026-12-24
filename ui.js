// The diary screens: today, adding food, targets and backup.
import * as store from './store.js';
import { gramsFor, readRecipe, soundsLikeMeal, splitMeal, splitText } from './recipe.js';
import { shrink } from './scanner.js';
import * as d from './diary.js';
import { localDate } from './food.js';
import * as metrics from './metrics.js';
import * as insights from './insights.js';
import { keyboardRoom, pullToClose, swipeDays, swipeRows } from './touch.js';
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
// A few choices side by side. Reads and changes like a select: .value and .onchange.
const seg = (options, value, label) => {
  const box = el('div', { className: 'seg', role: 'group', ariaLabel: label });
  const mark = () => { for (const b of box.children) b.setAttribute('aria-pressed', String(b.dataset.value === String(box.value))); };
  box.value = value;
  box.append(...options.map(([v, t]) => { const b = button(t, () => { box.value = v; mark(); box.onchange?.(); }, ''); b.dataset.value = v; return b; }));
  mark();
  return box;
};
const quietly = (text) => el('span', { className: 'vh', textContent: text });
const num = (input) => (input.value.trim() === '' ? undefined : Number(input.value.trim().replace(',', '.')));

let api;
let date = localDate();
let state = { entries: [], foods: [], meals: [], burns: [], weights: [], body: [], plans: [], tray: [], lessons: [], gone: new Set(), targets: null, profile: null, checkedIn: null };
let generic = null;
const mealNow = () => { const h = new Date().getHours(); return h < 11 ? 'Breakfast' : h < 15 ? 'Lunch' : h < 21 && h >= 17 ? 'Dinner' : 'Snacks'; };
let meal = mealNow();

async function load() {
  const [entries, foods, meals, burns, weights, body, targets, profile, plans, checkedIn] = await Promise.all([...store.DATA_STORES.map(store.all), store.get('targets'), store.get('profile'), store.get('plans'), store.get('checkinAt')]);
  const tray = (await store.get('tray')) || [];
  const lessons = (await store.get('lessons')) || [];
  // Foods you deleted. Adding one again, such as by its barcode, brings it back.
  const saved = new Set(foods.map((f) => f.id));
  const gone = new Set(((await store.get('gone')) || []).filter((id) => !saved.has(id)));
  // Profiles saved before goal weight existed have no goalLb and wait for the form.
  state = {
    entries: entries.map((e) => d.fillItem(e, details)), foods: foods.map((f) => d.fillFood(f, details)),
    meals: meals.map((m) => ({ ...m, items: m.items.map((i) => d.fillItem(i, details)) })),
    tray: tray.map((i) => d.fillItem(i, details)),
    lessons, gone, burns, weights, body, checkedIn: checkedIn || null, plans: plans || [], targets, profile: profile?.goalLb ? profile : null,
  };
}

// ---- FatSecret foods: details live in memory and the 'short' store, for under 24 hours ----
const details = new Map();
async function loadDetails() {
  details.clear();
  asked.clear();
  lastResults.clear();
  for (const row of await store.all('short')) {
    if (Date.now() - row.at < d.SHORT_LIFE) details.set(row.id, { ...row.food, at: row.at }); else await store.remove('short', row.id);
  }
}
// Returns why full details weren't available, if they weren't.
let lastResults = new Map();
async function fetchDetails(foods) {
  const wanted = new Map(foods.map((f) => [f.id, f]));
  const ids = [...wanted.keys()];
  const keep = async (list) => {
    const at = Date.now();
    const rows = list.filter(Boolean).map((food) => ({ id: food.id, at, food }));
    if (rows.length) await store.put('short', ...rows);
    rows.forEach((r) => { details.set(r.id, { ...r.food, at }); wanted.delete(r.id); });
  };
  let why;
  for (let i = 0; i < ids.length; i += 20) {
    try { await keep((await api('/foods?ids=' + ids.slice(i, i + 20).map((id) => id.slice(3)).join(','))).foods.map(d.fromFatSecret)); } catch (e) { why ??= e; if (!e.message.includes('FatSecret')) break; }
  }
  // Next best: the search reply, which has calories and macros.
  await keep([...wanted.keys()].map((id) => lastResults.get(id)).filter(Boolean).map(d.fromSearch));
  for (const typed of new Set([...wanted.values()].map((f) => f.typed).filter(Boolean))) {
    try { await keep((await online(typed)).filter((f) => wanted.has('fs-' + f.food_id)).map(d.fromSearch)); } catch (e) { why ??= e; break; }
  }
  if (wanted.size && why) throw why;
  return why?.message;
}
const stale = (foods) => [...new Map(foods.filter((f) => d.isRemote(f) && !(Date.now() - (details.get(f.id)?.at || 0) < d.SHORT_LIFE)).map((f) => [f.id, f])).values()];
// Refreshes what's on screen: this day, recents, favorites and saved meals.
let filling = false;
async function fill(everything) {
  const foods = everything ? state.entries.map((e) => e.food) : [...dayEntries().map((e) => e.food), ...d.recents(state.entries).map((e) => e.food), ...state.foods, ...state.meals.flatMap((m) => m.items.map((i) => i.food)), ...state.tray.map((i) => i.food)];
  const ids = stale(foods);
  if (!ids.length || (filling && !everything)) return;
  filling = true;
  try { await fetchDetails(ids); await load(); drawDay(); drawFinder(); drawMetrics(); drawTray(); } finally { filling = false; }
}
const quietFill = () => fill().catch(() => {});
// Saving always goes through here, so FatSecret names and numbers never reach permanent storage.
const put = (name, ...rows) => store.put(name, ...rows.map((r) => (name === 'entries' ? d.stripItem(r) : name === 'foods' ? d.stripFood(r) : { ...r, items: r.items.map(d.stripItem) })));
async function changed() {
  await store.set('dirty', Date.now());
  await load();
  const news = await followWeight();
  drawDay();
  drawFinder();
  drawMetrics();
  drawTray();
  drawStatus();
  if (news) toast(news);
  return news;
}

// Every change to the plan goes through here, so past days keep the one they had.
async function savePlan(profile, targets) {
  const { profile: was, targets: had } = state;
  const plans = d.keepPlan(state.plans, { profile: was, targets: had }, { profile, targets }, localDate());
  await store.set('plans', plans);
  if (profile) await store.set('profile', profile);
  if (targets) await store.set('targets', targets);
  Object.assign(state, { profile, targets, plans });
}

// A new weigh-in moves the plan and its targets. Returns what to say, if it's worth saying.
async function followWeight() {
  const to = d.followWeight(state, localDate());
  if (!to) return '';
  await savePlan(to.profile, to.targets);
  // Don't pull the form out from under you while you're typing in it.
  if (!$('profile').contains(document.activeElement)) await drawProfile();
  const kcal = to.targets?.auto ? whole(to.targets.kcal) : '';
  if (to.reached) return `You’ve reached your goal weight.${kcal ? ` Your target is now ${kcal} cal, to stay there.` : ''}`;
  return Math.abs(to.moved) >= 10 ? `Your target is now ${kcal} cal, based on your weight of ${to.profile.weightLb} lb.` : '';
}

export function updateReady() {
  $('update').hidden = false;
  $('update').querySelector('button').onclick = () => location.reload();
}

let toastTimer;
function toast(text, undo) {
  const t = $('toast');
  t.replaceChildren(el('span', text), ...(undo ? [button('Undo', async () => { hide(); await undo(); }, 'plain')] : []));
  const hide = () => { t.hidden = true; if (t.matches(':popover-open')) t.hidePopover(); };
  hide();
  t.hidden = false;
  // A popover sits above an open sheet, where a plain element would be covered.
  t.showPopover?.();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, undo ? 6000 : 4000);
}

// title: words, or { title, note, side } for a line under it and a button beside Close.
// Pulling down or tapping outside closes a sheet, unless keep is set because something typed would be lost.
function sheet(title, ...content) {
  const box = $('sheet');
  const { title: name, note: under, side, keep = false } = typeof title === 'string' ? { title } : title;
  box.dataset.keep = keep ? 'yes' : '';
  box.setAttribute('aria-label', name);
  box.replaceChildren(el('div', { className: 'sheet-top' }, el('i', { className: 'grab' }), el('h2', {}, el('span', name), under ? el('span', { className: 'small', textContent: under }) : null), side, button('×', () => box.close(), 'round quiet', 'Close')),
    el('div', { className: 'sheet-body' }, ...content.flat(9).filter((x) => x != null)));
  if (!box.open) box.showModal();
  box.scrollTop = 0;
  return box;
}
// A sheet opened from another sheet has Back where Close would be, so nothing unfinished is lost.
function subSheet(back, title, ...content) {
  const box = sheet(title, ...content);
  box.querySelector('.sheet-top > button:last-child').replaceWith(button('Back', back, 'quiet slim'));
  return box;
}
// What the top button does, for a pull or a tap outside.
const dismiss = () => { const box = $('sheet'); if (!box.dataset.keep) box.querySelector('.sheet-top > button:last-child')?.click(); };

// ---- Today ----
const dayEntries = (day = date) => state.entries.filter((e) => e.date === day).sort((a, b) => a.at - b.at);
// The diary keeps foods you've deleted, but they're no longer suggested, searched or matched to photos.
const offered = () => state.entries.filter((e) => !state.gone.has(e.food.id));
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
    const arc = svg('circle', { class: `arc ${k}`, cx: 60, cy: 60, r: 52, pathLength: 100, 'stroke-dasharray': `${size > 2 && size < 99.5 ? size - 0.8 : size} 100`, 'stroke-dashoffset': -from });
    from += size;
    return arc;
  });
  return svg('svg', { viewBox: '0 0 120 120', 'aria-hidden': 'true' }, svg('circle', { class: 'rim', cx: 60, cy: 60, r: 52 }), ...arcs);
}

const bar = (k, value, target) => el('progress', { className: k, max: target || 1, value: target ? Math.min(value || 0, target) : 0 });
const whole = (n) => Math.round(n || 0).toLocaleString();

// The summary has two pages you swipe between: energy with macros, then other nutrients.
let page = 0;
const ring = (parts, full) => {
  let from = 0;
  const arcs = parts.filter(([, v]) => v > 0).map(([k, v]) => {
    const size = Math.min(100 - from, (v / full) * 100);
    const arc = svg('circle', { class: `arc ${k}`, cx: 60, cy: 60, r: 52, pathLength: 100, 'stroke-dasharray': `${size > 2 && size < 99.5 ? size - 0.8 : size} 100`, 'stroke-dashoffset': -from });
    from += size;
    return arc;
  });
  return svg('svg', { viewBox: '0 0 120 120', 'aria-hidden': 'true' }, svg('circle', { class: 'rim', cx: 60, cy: 60, r: 52 }), ...arcs);
};
const dial = (label, value, drawing, onclick) => el('button', { type: 'button', className: 'dial', onclick }, el('span', { className: 'plate' }, drawing, el('strong', value)), el('span', label));

// When the day changes, the rings move from where they were, so you see what a food did.
let shownArcs = { day: '', at: new Map() };
function moveArcs(root) {
  const at = new Map();
  const before = shownArcs.day === date ? shownArcs.at : new Map();
  [...root.querySelectorAll('.plate')].forEach((p, i) => p.querySelectorAll('.arc').forEach((arc) => {
    const key = i + arc.getAttribute('class');
    const now = ['stroke-dasharray', 'stroke-dashoffset'].map((k) => arc.getAttribute(k));
    at.set(key, now);
    const was = before.get(key);
    if (!was || String(was) === String(now)) return;
    const set = ([a, b]) => { arc.setAttribute('stroke-dasharray', a); arc.setAttribute('stroke-dashoffset', b); };
    set(was);
    requestAnimationFrame(() => requestAnimationFrame(() => set(now)));
  }));
  shownArcs = { day: date, at };
}

function energyPage(sum, partial, t) {
  const eaten = Math.round(sum.kcal || 0);
  const left = t.kcal ? Math.round(t.kcal) - eaten : null;
  const burn = burnFor(date);
  const { profile } = planFor(date);
  const e = profile ? d.energy(profile, burn) : null;
  const burned = e ? e.total : burn?.active;
  $('mini-left').textContent = left === null ? '' : `${whole(Math.abs(left))} ${left < 0 ? 'over' : 'left'}`;
  return el('div', {}, el('div', { className: 'dials' },
    dial('Eaten', `${partial.has('kcal') ? '≥' : ''}${whole(eaten)}`, plate(sum, t.kcal), () => sources('kcal', dayEntries())),
    dial('Burned', burned == null ? '–' : whole(burned), ring(e ? [['rest', e.bmr], ['move', e.adjusted + e.tracker], ['work', e.exercise]] : [], e ? e.bmr + e.adjusted + e.tracker + e.exercise : 1), burnSheet),
    dial(left !== null && left < 0 ? 'Over' : 'Left', left === null ? '–' : whole(Math.abs(left)), ring(left === null ? [] : left < 0 ? [['over', 1]] : [['kcal', left]], left < 0 ? 1 : t.kcal || 1), () => (t.kcal ? burnSheet() : openSettings('targets')))),
  el('div', { className: 'gauges three' }, MACROS.map(([k, label]) => el('button', { type: 'button', className: 'gauge', onclick: () => sources(k, dayEntries()) },
    el('span', {}, el('b', label), el('span', {}, `${partial.has(k) ? '≥' : ''}${whole(sum[k])}`, el('small', t[k] ? `/${whole(t[k])}` : ' g'))), bar(k, sum[k], t[k])))));
}

const SHORT = { kcal: 'Calories', satfat: 'Sat fat' };
function nutrientBar(k, sum, partial, goal) {
  const [, label, unit] = d.NUTRIENTS.find(([key]) => key === k);
  const amount = `${partial.has(k) ? '≥' : ''}${whole(sum[k])}`;
  return el('button', { type: 'button', className: 'gauge', onclick: () => sources(k, dayEntries()) },
    el('span', {}, el('b', SHORT[k] || label), el('span', `${amount} ${unit}`)),
    bar(d.tone(k, sum[k], goal), sum[k], goal));
}

function drawSummary(sum, partial, t) {
  const pages = el('div', { id: 'pages' },
    energyPage(sum, partial, t),
    el('div', { className: 'gauges two' }, ['fiber', 'sugar', 'satfat', 'sodium', 'potassium', 'calcium', 'iron', 'vitaminD'].map((k) => nutrientBar(k, sum, partial, t[k] || d.DAILY_VALUES[k]))));
  const dots = ['Energy and macros', 'Other nutrients'].map((name, i) => button('', () => { page = i; pages.scrollTo({ left: i * pages.clientWidth, behavior: 'smooth' }); }, 'pip', name));
  const mark = () => dots.forEach((x, i) => x.setAttribute('aria-current', String(i === page)));
  pages.onscroll = () => { if (pages.clientWidth) { page = Math.max(0, Math.min(1, Math.round(pages.scrollLeft / pages.clientWidth))); mark(); } };
  mark();
  $('summary').replaceChildren(pages, el('div', { className: 'pips' }, dots), ...(t.kcal ? [] : [button('Set your targets', () => openSettings('targets'), 'wide')]));
  keepPage();
  moveArcs(pages);
}
// Redrawing or leaving the tab resets the scroll, so put the page back.
function keepPage() { const pages = $('pages'); if (pages?.clientWidth) pages.scrollLeft = page * pages.clientWidth; }

const burnFor = (day) => state.burns.find((b) => b.id === day);
const planFor = (day) => d.planOn(state, day);
const targetsFor = (day) => { const p = planFor(day); return d.dayTargets(p.targets, p.profile, burnFor(day), day); };
// The same without the change for a higher or lower day of the week.
const flatTargetsFor = (day) => { const p = planFor(day); return d.dayTargets(p.targets, p.profile, burnFor(day)); };
const row = (label, value, note) => el('div', { className: 'line' }, el('span', {}, label, note ? el('span', { className: 'small', textContent: note }) : null), el('span', value));

const workoutName = (w) => w.name.replace(/_/g, ' ').replace(/^([A-Z ]+)$/, (x) => x[0] + x.slice(1).toLowerCase());
// Workouts from Google Health, and what they did to the day's goal.
function drawBurn() {
  const workouts = burnFor(date)?.workouts || [];
  $('burn').hidden = !workouts.length;
  if (!workouts.length) return;
  const { profile: p, targets } = planFor(date);
  const { above } = p ? d.energy(p, burnFor(date)) : { above: 0 };
  const raised = targets?.kcal && p?.addBurned ? flatTargetsFor(date).kcal - (targets.auto && !d.plan(p).error ? d.plan(p).targets.kcal : targets.kcal) : 0;
  const note = !targets?.kcal ? 'Set your targets to have these raise your goal' : !p?.addBurned ? 'Not added to your goal. You can turn that on in Settings.' : raised >= 1 ? `Goal raised by ${whole(raised)} cal` : above > 0 ? 'Your goal stays at the safe minimum' : 'Goal not raised yet: activity is still within your baseline';
  $('burn').replaceChildren(el('div', { className: 'pair' }, el('h2', {}, 'Workouts', el('span', { className: 'small', textContent: note })), button('Details', burnSheet, 'quiet')),
    ...workouts.map((w) => row(workoutName(w), w.kcal ? `${whole(w.kcal)} cal` : 'No calories recorded', `${w.minutes} min`)));
}

function burnSheet() {
  const { profile: p, targets } = planFor(date);
  const burn = burnFor(date);
  const synced = burn ? `${burn.steps == null ? '' : whole(burn.steps) + ' steps · '}synced ${new Date(burn.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Not synced for this day';
  const refresh = button('Sync now', async () => { await sync(true); if ($('sheet').open) burnSheet(); }, 'quiet');
  if (!p) {
    sheet('Burned', el('p', burn?.active == null ? 'Add your weight and goal in Settings to see your total burn.' : `${whole(burn.active)} active calories. Add your weight and goal in Settings to see your total burn.`), el('p', { className: 'small', textContent: synced }),
      el('div', { className: 'row' }, button('Set up', () => { $('sheet').close(); openSettings('targets'); }, ''), refresh));
    return;
  }
  const e = d.energy(p, burn);
  const plan = d.plan(p);
  const t = targetsFor(date);
  const flat = flatTargetsFor(date);
  const signed = (n) => `${n < 0 ? '−' : '+'}${whole(Math.abs(n))}`;
  const base = targets?.auto && !plan.error ? [row('Maintenance', whole(plan.maintain), p.burnFix ? 'resting + baseline, corrected' : 'resting + baseline'), row(plan.change < 0 ? 'Deficit' : 'Surplus', signed(plan.change), `${d.round(Math.abs(plan.change) / 50) / 10} lb a week`)] : targets ? [row('Your own target', whole(targets.kcal))] : [];
  const floorNote = targets?.auto && plan.change < 0 && flat.kcal === plan.floor ? row('Raised to the safe minimum', whole(plan.floor)) : null;
  sheet(`Burned ${whole(e.total)} cal`, el('p', { className: 'small', textContent: synced }), el('div', { className: 'keyed' },
    el('i', { className: 'rest' }), row('Resting (BMR)', whole(e.bmr)),
    el('i', { className: 'move' }), row('Baseline activity left', whole(e.adjusted), `${whole(e.baseline)} at the start of the day`),
    el('i', { className: 'move' }), row('Activity from Google Health', whole(e.tracker), 'outside workouts'),
    el('i', { className: 'work' }), row('Workouts', whole(e.exercise), (burn?.workouts || []).map((w) => `${workoutName(w)}, ${w.minutes} min`).join(' · ')),
    e.fix ? [el('i', { className: 'other' }), row('Correction from your weigh-ins', signed(e.fix), 'set at a weekly check-in')] : null),
    targets ? el('div', { className: 'sum' }, ...base, p.addBurned ? row('Burned above baseline', signed(e.above)) : null, floorNote, t.kcal !== flat.kcal ? row(t.kcal > flat.kcal ? 'Higher day' : 'Lower day', signed(t.kcal - flat.kcal), 'same total over the week') : null, row('Target for this day', whole(t.kcal))) : null,
    el('div', { className: 'row' }, refresh));
}

// Brings in the shown day, yesterday and today. Asks Google at most every 10 minutes unless tapped.
async function fetchBurns(from, to) {
  for (let day = from; day <= to; day = shift(day, 7)) {
    const count = Math.min(7, Math.round((Date.parse(to) - Date.parse(day)) / 86400000) + 1);
    const { days } = await api(`/activity?from=${day}&days=${count}`);
    const got = days.filter((x) => x.active !== null || x.steps !== null || x.workouts.length);
    const at = Date.now();
    if (got.length) await store.put('burns', ...got.map(({ date: id, ...rest }) => ({ id, at, ...rest })));
  }
}

// The last 90 days of weigh-ins, the longest range Metrics shows. Returns the newest one Google has.
async function fetchWeights(today) {
  const from = shift(today, -89);
  const { weights: got } = await api(`/weight?from=${from}&days=90`);
  const { put: rows, remove } = d.mergeWeights(await store.all('weights'), got, from, today);
  if (rows.length) await store.put('weights', ...rows);
  for (const id of remove) await store.remove('weights', id);
  return got.at(-1);
}

// Sleep and resting heart rate, a month at a time.
async function fetchBody(from, to) {
  for (let day = from; day <= to; day = shift(day, 30)) {
    const count = Math.min(30, Math.round((Date.parse(to) - Date.parse(day)) / 86400000) + 1);
    const { days = [] } = await api(`/body?from=${day}&days=${count}`);
    if (days.length) await store.put('body', ...days.map(({ date: id, sleep, resting }) => ({ id, sleep, resting })));
  }
}

let syncing = false;
export async function sync(asked) {
  if (syncing || (!asked && Date.now() - ((await store.get('syncAt')) || 0) < 600000)) return;
  if (!asked && !((await store.get('url')) && (await store.get('code')))) return;
  syncing = true;
  const say = (text, bad) => { $('out-steps').textContent = text; $('out-steps').classList.toggle('bad', !!bad); $('dot-steps').className = `dot ${bad ? 'bad' : 'ok'}`; };
  try {
    const today = localDate();
    // Goes back to the last sync, so days you didn't open the app are filled in too (up to four weeks).
    const last = await store.get('syncAt');
    const back = last ? shift(localDate(new Date(last)), -1) : shift(today, -6);
    await fetchBurns(back < shift(today, -27) ? shift(today, -27) : back, today);
    if (asked && date < back) await fetchBurns(date, date);
    // Weight is separate, so a problem with it never holds up your activity.
    let scale;
    try {
      const newest = await fetchWeights(today);
      scale = newest ? `Latest weight: ${newest.lb} lb on ${new Date(`${newest.date}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}.` : 'No weigh-ins in Google Health in the last 90 days.';
    } catch (e) { scale = `Weight didn’t sync. ${e.message}`; }
    // Sleep is a bonus: without it, everything else still counts as synced.
    try {
      const since = await store.get('bodyFrom');
      const first = shift(today, -29);
      await fetchBody(since && back > first ? back : first, today);
      if (!since) await store.set('bodyFrom', first);
    } catch (e) { scale += ` Sleep didn’t sync. ${e.message}`; }
    const at = Date.now();
    await store.set('syncAt', at);
    const news = await changed();
    const now = burnFor(today);
    say(now ? `Today: ${now.steps == null ? '?' : whole(now.steps)} steps, ${now.active == null ? '?' : whole(now.active)} active calories. ${scale}` : `Connected, but no activity for today yet. Open the Google Health app to sync your Fitbit, then try again. ${scale}`);
    if (asked && !news) toast('Synced with Google Health.');
  } catch (e) {
    say(e.message, true);
    if (asked || e.needsSignIn) toast(e.needsSignIn ? 'Google needs you to sign in again. Go to Settings, Google Health.' : e.message);
  } finally { syncing = false; }
}

// Where a nutrient came from.
function sources(key, entries, when = 'this day') {
  const [, label, unit] = d.NUTRIENTS.find(([k]) => k === key);
  const { rows, total, unlisted } = d.contributors(entries, key);
  const of = unit ? ` ${unit}` : '';
  const more = el('div');
  sheet(label, el('p', { className: 'small', textContent: rows.length ? `${whole(total)}${of} ${when}, by food` : entries.length ? `None recorded ${when}.` : 'Nothing logged yet.' }),
    ...rows.slice(0, 25).map((r) => el('div', { className: 'source' }, row(r.name, `${whole(r.amount)}${of}`, `${Math.round((r.amount / total) * 100)}%${r.times > 1 ? ` · ${r.times} times` : ''}`), el('progress', { className: 'other', max: rows[0].amount, value: r.amount }))),
    unlisted.length ? el('p', { className: 'small', textContent: `Not listed for: ${unlisted.slice(0, 8).join(', ')}${unlisted.length > 8 ? ` and ${unlisted.length - 8} more` : ''}. The real total may be higher.` }) : null,
    when === 'this day' && d.DAILY_VALUES[key] && !targetsFor(date)?.[key] ? el('p', { className: 'small', textContent: `The bar fills at ${whole(d.DAILY_VALUES[key])}${of}, the FDA Daily Value.` }) : null, more);
  if (when === 'this day' && date === localDate()) fillGap(key, total, more).catch(() => {});
}
// Foods that would add the most of a nutrient you're short on, and still fit today.
async function fillGap(key, total, box) {
  const goal = targetsFor(date)?.[key] || d.DAILY_VALUES[key];
  const left = leftNow()?.kcal;
  if (!goal || !left || !insights.FILLABLE.includes(key)) return;
  const list = await genericFoods();
  const simple = insights.RICH_FOODS.map(([name, count]) => [list.find((f) => f.name === name), count]).filter(([f]) => f);
  const [, label, unit] = d.NUTRIENTS.find(([k]) => k === key);
  const picks = insights.richIn(key, { entries: offered(), foods: state.foods, simple, gap: goal - total, left, meal, today: localDate() });
  if (!picks.length || !box.isConnected) return;
  box.replaceChildren(el('h3', `To get more ${label.toLowerCase()}`), ...picks.map(({ item, amount, kcal }) => foodRow(item.food, `${d.amountText(item)}, adds ${amount < 10 ? d.round(amount) : whole(amount)} ${unit}`, () => trayAdd(toItem(item.food, item.unit, item.qty, { serving: item.serving })), kcal)));
}

function drawDay() {
  const list = dayEntries();
  const { sum, partial } = d.totals(list);
  const t = targetsFor(date) || {};
  const today = localDate();
  $('date').value = date;
  $('day-name').textContent = date === today ? 'Today' : date === shift(today, -1) ? 'Yesterday' : new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  drawSummary(sum, partial, t);
  drawBurn();
  $('credit').replaceChildren(...(list.some((e) => d.isRemote(e.food)) ? [credit()] : []));
  quietFill();
  const ounces = Math.round(sum.water || 0);
  $('water').textContent = `${ounces}${t.water ? ` of ${Math.round(t.water)}` : ''} fl oz${sum.caffeine ? `\n${partial.has('caffeine') ? '≥' : ''}${whole(sum.caffeine)} mg caffeine` : ''}`;
  $('water-undo').hidden = !list.some((e) => e.meal === 'Water');
  $('water-bar').replaceChildren(...(t.water ? [bar('burned', sum.water, t.water)] : []));
  drawNotice(today);

  // The meal you're about to log comes first. Once it has a food in it, it goes back to its place.
  const next = nextMeal(list, today);
  const first = list.some((e) => e.meal !== 'Water') ? next?.name : null;
  $('meals').replaceChildren(...[...d.MEALS].sort((a, b) => (b === first) - (a === first)).map((name) => {
    const items = list.filter((e) => e.meal === name);
    const total = d.totals(items);
    const facts = items.length ? `${total.partial.has('kcal') ? '≥' : ''}${whole(total.sum.kcal)} cal${total.sum.protein === undefined ? '' : `, ${total.partial.has('protein') ? '≥' : ''}${whole(total.sum.protein)} g protein`}` : name === next?.name && next.kcal ? `about ${whole(next.kcal)} cal to spend` : '';
    return el('section', { className: 'meal' },
      el('div', { className: 'pair meal-top' },
        el('button', { type: 'button', className: 'meal-name', ariaLabel: `${name}. ${facts || 'Nothing yet'}. Options`, onclick: () => mealMenu(name, items) }, el('strong', name), el('span', { className: 'small', textContent: facts }), el('i', { className: 'dots', ariaHidden: 'true' })),
        button('+', () => { meal = name; showTab('add'); }, 'round quiet add', `Add to ${name}`)),
      items.map(diaryRow), name === next?.name ? quickLog(name) : null);
  }));
}

const SOURCE = { 'USDA FoodData Central': 'USDA' };
const sourceName = (food) => SOURCE[food.source] || food.source;
// One logged food. Swiping it left deletes it; tapping opens it, where Delete is a button too.
const diaryRow = (e) => { const box = el('div', { className: 'swipe' }, el('button', { type: 'button', className: `item${e.photo ? ' pictured' : ''}`, onclick: () => editEntry(e) },
  e.photo ? thumbOf(e.photo) : null, el('span', {}, el('span', { className: 'name', textContent: e.food.name }), el('span', { className: 'small', textContent: [d.amountText(e), e.estimate ? (e.estimate === 'said' ? 'described' : 'photo estimate') : '', sourceName(e.food)].filter(Boolean).join(' · ') })),
  el('span', {}, e.food.waiting || d.entryNutrients(e).kcal === undefined ? '?' : whole(d.entryNutrients(e).kcal), quietly(' calories')))); box.dataset.id = e.id; return box; };
async function deleteEntry(e) {
  await store.remove('entries', e.id);
  await changed();
  toast(`Deleted ${e.food.name}.`, async () => { await put('entries', e); await changed(); });
}

// The next main meal with nothing in it, and what the plan leaves for it.
const MEAL_ENDS = { Breakfast: 11, Lunch: 15, Dinner: 24 };
function nextMeal(list, today) {
  if (date !== today) return null;
  const hour = new Date().getHours();
  const name = Object.keys(MEAL_ENDS).find((m) => hour < MEAL_ENDS[m] && !list.some((e) => e.meal === m));
  if (!name) return null;
  const targets = targetsFor(date);
  const aim = targets?.kcal ? Math.round(d.mealAim(targets, list, name, hour).aim.kcal / 10) * 10 : 0;
  return { name, kcal: aim >= 100 ? aim : 0 };
}
// One tap logs what you usually have at this meal, or all of yesterday's.
function quickLog(name) {
  const past = offered().filter((e) => e.meal === name && e.date < date);
  const before = dayEntries(shift(date, -1)).filter((e) => e.meal === name && !state.gone.has(e.food.id));
  const chip = (label, kcal, items) => el('button', { type: 'button', className: 'quick', ariaLabel: `Log ${label}, ${kcal} calories`, onclick: () => logAll(d.copyEntries(items, date, name), `Added ${items.length > 1 ? `${items.length} foods` : items[0].food.name} to ${name}.`) }, el('span', label), el('b', kcal));
  const sum = (items) => { const t = itemKcal(items); return `${t.partial.has('kcal') ? '≥' : ''}${whole(t.sum.kcal)}`; };
  const chips = [...(before.length > 1 ? [chip(`Yesterday’s ${name.toLowerCase()}`, sum(before), before)] : []), ...d.usual(past, name, date, 4).map((e) => chip(e.food.name, sum([e]), [e]))];
  return chips.length ? el('div', { className: 'quicks' }, chips) : null;
}

// Once a week, when your weigh-ins and food disagree with the estimate enough to matter.
function drawNotice(today) {
  const got = date === today && insights.checkInDue(state.checkedIn, today) && state.weights.length ? insights.checkIn(state, today) : null;
  $('notice').replaceChildren(...(got?.change ? [el('button', { type: 'button', className: 'checkin brief', onclick: () => sheet('Weekly check-in', checkInCard(got, today)) },
    el('span', {}, el('b', 'Weekly check-in'), el('span', { className: 'small', textContent: `You seem to burn ${got.gap > 0 ? 'more' : 'less'} than estimated` })), el('span', { className: 'review' }, 'Review'))] : []));
}
const tens = (n) => whole(Math.round(n / 10) * 10);
function checkInCard(got, today, later = true) {
  const { change } = got;
  const close = () => { if ($('sheet').open) $('sheet').close(); };
  return el('section', { className: 'checkin' }, later ? null : el('h2', 'Weekly check-in'),
    el('p', `Your weigh-ins and food point to about ${tens(got.kcal)} calories burned a day, ${tens(Math.abs(got.gap))} ${got.gap > 0 ? 'more' : 'less'} than the estimate.`),
    el('p', { className: 'swap' }, el('span', whole(state.targets.kcal)), el('i', { ariaHidden: 'true' }, '→'), quietly(' to '), el('strong', whole(change.targets.kcal)), el('span', 'cal a day')),
    el('p', { className: 'small', textContent: [`From ${got.logged} logged days and ${got.weighIns} weigh-ins, give or take ${tens(got.margin)} calories.`, change.more ? 'This moves partway, and next week continues from there.' : '', got.floored ? 'Held at the safe minimum.' : ''].filter(Boolean).join(' ') }),
    el('div', { className: 'row' }, button(`Use ${whole(change.targets.kcal)}`, async () => {
      close();
      const { profile, targets, plans, checkedIn } = state;
      await savePlan(change.profile, change.targets);
      await store.set('checkinAt', today);
      await changed();
      await drawProfile();
      toast(`Your target is now ${whole(change.targets.kcal)} cal.`, async () => {
        await store.set('profile', profile);
        await store.set('targets', targets);
        await store.set('plans', plans);
        await store.set('checkinAt', checkedIn);
        await changed();
        await drawProfile();
      });
    }, ''), later ? button('Not this week', async () => { close(); await store.set('checkinAt', today); await changed(); }) : null));
}

// ---- Photos of what you logged: kept on this phone only, one per plate ----
const thumbs = new Map();
function thumbOf(id) {
  const img = el('img', { className: 'thumb', alt: '', hidden: !thumbs.has(id) });
  if (thumbs.has(id)) img.src = thumbs.get(id);
  else {
    store.one('photos', id).then((p) => {
      if (!p) return;
      thumbs.set(id, `data:image/jpeg;base64,${p.thumb}`);
      img.src = thumbs.get(id);
      img.hidden = false;
    }).catch(() => {});
  }
  return img;
}
async function keepPhoto(picture) {
  const id = crypto.randomUUID();
  await store.put('photos', { id, at: Date.now(), ...picture });
  return id;
}
// Photos nothing points to any more: a cleared plate, or an entry you deleted. Only at launch, so Undo keeps its photo.
async function tidyPhotos() {
  const used = new Set([...state.entries, ...state.tray].map((x) => x.photo));
  for (const id of await store.ids('photos')) if (!used.has(id)) await store.remove('photos', id);
}
const pictureOf = async (id) => { const p = await store.one('photos', id).catch(() => null); return p ? `data:image/jpeg;base64,${p.image}` : null; };
// The whole plate: the photo, what it added up to, and each food from it.
async function photoSheet(id, back) {
  const src = await pictureOf(id);
  const items = state.entries.filter((e) => e.photo === id).sort((a, b) => a.at - b.at);
  if (!src || !items.length) return;
  const { sum, partial } = d.totals(items);
  const day = new Date(`${items[0].date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  (back ? subSheet.bind(null, back) : sheet)(`${items[0].meal}, ${day}`, el('img', { className: 'shot', src, alt: 'Your photo of this meal' }),
    el('div', { className: 'preview' }, el('strong', `${partial.has('kcal') ? 'at least ' : ''}${whole(sum.kcal)} cal`),
      el('div', { className: 'macros' }, MACROS.map(([k, label]) => el('div', { className: k }, el('span', label), el('strong', `${partial.has(k) ? '≥' : ''}${whole(sum[k])} g`))))),
    items.map((e) => el('button', { type: 'button', className: 'item', onclick: () => editEntry(e) }, el('span', {}, e.food.name, el('span', { className: 'small', textContent: d.amountText(e) })), el('span', kcalText(d.entryNutrients(e))))),
    button('Delete photo', async () => {
      if (!confirm('Delete this photo? The foods stay in your diary.')) return;
      $('sheet').close();
      await put('entries', ...items.map(({ photo, ...e }) => e));
      await store.remove('photos', id);
      thumbs.delete(id);
      await changed();
      toast('Photo deleted.');
    }, 'danger wide'));
}
// Every meal photo, newest first, at the foot of Metrics.
let galleryRows = 3;
let galleryShown = '';
function drawGallery() {
  if ($('view-metrics').hidden) return;
  const plates = new Map();
  for (const e of state.entries) if (e.photo) plates.set(e.photo, [...(plates.get(e.photo) || []), e]);
  const all = [...plates].map(([id, items]) => ({ id, items, date: items[0].date, at: Math.max(...items.map((e) => e.at)) })).sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at);
  const list = all.slice(0, galleryRows * 3).map((p) => ({ ...p, kcal: d.totals(p.items) }));
  // Redrawn only when something in it changed, so the pictures don't reload under you.
  const now = JSON.stringify([all.length, list.map((p) => [p.id, p.date, p.kcal.sum.kcal])]);
  if (now === galleryShown) return;
  galleryShown = now;
  $('gallery').hidden = !all.length;
  const today = localDate();
  $('gallery').replaceChildren(el('h2', {}, 'Meal photos', el('span', { className: 'small', textContent: String(all.length) })),
    el('div', { className: 'photos' }, list.map((p) => {
      const when = p.date === today ? 'Today' : p.date === shift(today, -1) ? 'Yesterday' : new Date(`${p.date}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      const cal = `${p.kcal.partial.has('kcal') ? '≥' : ''}${whole(p.kcal.sum.kcal)} cal`;
      const img = el('img', { alt: '' });
      pictureOf(p.id).then((src) => { if (src) img.src = src; });
      return el('button', { type: 'button', ariaLabel: `${p.items[0].meal}, ${when}, ${cal}`, onclick: () => photoSheet(p.id) }, img, el('strong', cal), el('span', when));
    })),
    ...(all.length > list.length ? [button('Show more', () => { galleryRows += 10; drawGallery(); }, 'quiet wide')] : []));
}
async function drawPhotoCount() {
  const count = (await store.ids('photos')).length;
  $('photos-kept').hidden = !count;
  $('photos-kept').replaceChildren(el('span', { className: 'small', textContent: `${count} meal photo${count === 1 ? '' : 's'} kept on this phone` }), button('Delete all', async () => {
    if (!confirm('Delete every meal photo? Your diary and its numbers stay.')) return;
    await put('entries', ...state.entries.filter((e) => e.photo).map(({ photo, ...e }) => e));
    await saveTray(state.tray.map(({ photo, ...i }) => i));
    await store.clear('photos');
    thumbs.clear();
    await changed();
    drawPhotoCount();
    toast('Photos deleted.');
  }, 'danger'));
}

function mealMenu(name, items) {
  const { sum, partial } = d.totals(items);
  const today = localDate();
  sheet(name, items.length ? el('div', { className: 'preview' }, el('strong', `${partial.has('kcal') ? '≥' : ''}${whole(sum.kcal)} cal`),
    el('div', { className: 'macros' }, MACROS.map(([k, label]) => el('div', { className: k }, el('span', label), el('strong', `${partial.has(k) ? '≥' : ''}${whole(sum[k])} g`))))) : null,
  el('div', { className: 'stack' }, items.length && date !== today ? button('Log this meal today', async () => { $('sheet').close(); await logAll(d.copyEntries(items.filter((e) => !state.gone.has(e.food.id)), today, name), `Added ${name.toLowerCase()} to today.`); }, '') : null,
    button('Copy from another day', () => copyFrom(name)), items.length ? button('Save as a meal', () => saveMeal(items)) : null,
    items.length ? button('Move to another meal', () => sheet(`Move ${name.toLowerCase()}`, el('div', { className: 'stack' }, d.MEALS.filter((m) => m !== name).map((m) => button(m, async () => {
      $('sheet').close();
      await put('entries', ...items.map((e) => ({ ...e, meal: m })));
      await changed();
      toast(`Moved to ${m}.`, async () => { await put('entries', ...items); await changed(); });
    }))))) : null));
}

function copyFrom(name) {
  const from = el('input', { type: 'date', value: shift(date, -1) });
  const list = el('div');
  let picks = [];
  const draw = () => {
    picks = dayEntries(from.value).filter((e) => (name ? e.meal === name : e.meal !== 'Water')).map((e) => ({ e, box: el('input', { type: 'checkbox', checked: true }) }));
    list.replaceChildren(...(picks.length ? picks.map(({ e, box }) => el('label', { className: 'check' }, box, el('span', {}, e.food.name, el('span', { className: 'small', textContent: `${d.amountText(e)}${name ? '' : ` · ${e.meal}`}` })))) : [say('Nothing logged then.')]));
  };
  from.onchange = draw;
  draw();
  sheet(name ? `Copy ${name}` : 'Copy a day', field('From', from), list, button('Copy ticked foods', async () => {
    const found = picks.filter((p) => p.box.checked).map((p) => p.e);
    if (!found.length) return;
    $('sheet').close();
    await logAll(d.copyEntries(found, date, name), `Copied ${found.length}.`);
  }, ''));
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

async function logAll(entries, text) {
  await put('entries', ...entries);
  await changed();
  toast(text, async () => { for (const e of entries) await store.remove('entries', e.id); await changed(); });
}
const log = (food, unit, qty, inMeal = meal, serving) => logAll([{ ...d.makeEntry(food, unit, qty, date, inMeal), serving }], inMeal === 'Water' ? 'Water added.' : `Added ${food.name} to ${inMeal}.`);

// ---- The plate: gather several foods, then log them together ----
const itemKcal = (items) => d.totals(items.map((i) => ({ ...i, meal: '' })));
let trayWrite = Promise.resolve();
function saveTray(items) {
  trayWrite = writeTray(items);
  return trayWrite;
}
async function writeTray(items) {
  await store.set('tray', items.map((i) => d.stripItem(i)));
  await load();
  drawTray();
}
const toItem = (food, unit = 0, qty, extra = {}) => ({ key: crypto.randomUUID(), food, unit, qty: qty ?? (food.servings[unit].label === 'g' ? 100 : 1), ...extra });
async function trayAdd(...items) {
  const full = [];
  for (const i of items) {
    if (!d.isRemote(i.food)) { full.push(i); continue; }
    if (stale([i.food]).length) { try { await fetchDetails([i.food]); } catch (e) { toast(e.message); continue; } }
    if (!details.has(i.food.id)) { toast('fatsecret has no details for that one.'); continue; }
    full.push(i.serving ? d.fillItem(i, details) : { ...i, food: d.fillFood(i.food, details) });
  }
  if (full.length) await saveTray([...state.tray, ...full]);
}
// The amount you last used, or one serving.
function trayAddFood(food) {
  const last = d.recents(state.entries, 1000).find((e) => e.food.id === food.id);
  return trayAdd(last ? toItem(last.food, last.unit, last.qty, { serving: last.serving }) : { ...toItem(food.servings ? food : { ...food, servings: [{ label: 'serving', factor: 1 }], nutrients: {} }) });
}

function drawTray() {
  const show = state.tray.length > 0 && (!$('view-add').hidden || !$('view-today').hidden);
  $('tray').hidden = !show;
  for (const b of document.querySelectorAll('[data-plate]')) markPlated(b);
  document.body.classList.toggle('has-tray', show);
  if (!show) return;
  const { sum, partial } = itemKcal(state.tray);
  $('tray-open').replaceChildren(el('strong', `${state.tray.length} on your plate`), el('span', { className: 'small', textContent: `${partial.has('kcal') ? 'at least ' : ''}${whole(sum.kcal)} cal · tap to review` }));
  $('tray-log').textContent = `Log to ${meal}`;
}
async function logTray(inMeal = meal) {
  await trayWrite;
  const now = Date.now();
  const items = state.tray;
  if (!items.length) return;
  const entries = items.map((i, n) => ({ ...d.makeEntry(i.food, i.unit, i.qty, date, inMeal, crypto.randomUUID(), now + n), serving: i.serving, ...(i.estimate ? { estimate: i.estimate, asked: i.asked } : {}), ...(i.photo ? { photo: i.photo } : {}) }));
  const before = state.lessons;
  const lessons = items.reduce(d.learn, before);
  if (lessons !== before) await store.set('lessons', lessons);
  await store.set('tray', []);
  missing = [];
  photoAsk = trayNote = '';
  await put('entries', ...entries);
  await changed();
  if (!$('view-add').hidden) showTab('today');
  toast(`Logged ${entries.length} to ${inMeal}.`, async () => {
    for (const e of entries) await store.remove('entries', e.id);
    await store.set('tray', items.map((i) => d.stripItem(i)));
    await store.set('lessons', before);
    await changed();
  });
}

// Foods from a photo or a description with no match in any database wait here for you to pick one.
let missing = [];
let photoAsk = '';
let trayNote = '';
function openTray() {
  const { tray } = state;
  if (!tray.length && !missing.length) { $('sheet').close(); return; }
  const mealBox = seg(d.MEALS.map((m) => [m, m]), meal, 'Meal');
  mealBox.onchange = () => { meal = mealBox.value; drawTray(); drawFinder(); send.textContent = `Log to ${meal}`; };
  const send = button(`Log to ${meal}`, async () => { $('sheet').close(); await logTray(mealBox.value); }, 'go');
  const totals = el('div', { className: 'preview' });
  const low = el('p', { className: 'small' });
  const draw = () => {
    const { sum, partial } = itemKcal(state.tray);
    const left = targetsFor(date)?.kcal ? Math.round(targetsFor(date).kcal - (d.totals(dayEntries()).sum.kcal || 0) - (sum.kcal || 0)) : null;
    totals.replaceChildren(el('strong', `${partial.has('kcal') ? 'at least ' : ''}${whole(sum.kcal)} cal`), ...(left === null ? [] : [el('span', left < 0 ? `${whole(-left)} over for the day` : `leaves ${whole(left)} for the day`)]),
      el('div', { className: 'macros' }, MACROS.map(([k, label]) => el('div', { className: k }, el('span', label), el('strong', `${partial.has(k) ? '≥' : ''}${whole(sum[k])} g`)))));
    // Weights guessed from a photo tend to come out low, by about a third in an NIH study. One you changed is yours.
    const guessKcal = itemKcal(state.tray.filter((i) => i.estimate === 'photo' && i.byWeight && !amountChanged(i))).sum.kcal || 0;
    low.hidden = !guessKcal;
    low.textContent = `Photo weights often come out low. This could be as high as ${whole((sum.kcal || 0) - guessKcal + guessKcal / 0.67)} cal, so check the amounts.`;
  };
  sheet('On your plate', trayNote ? el('p', { className: 'hint', textContent: trayNote }) : null,
    ...tray.map((i) => trayLine(i, draw)),
    ...missing.map((m) => el('div', { className: 'pair' }, el('span', {}, m.name, el('span', { className: 'small', textContent: `No match found${m.grams > 0 ? ` · about ${Math.round(m.grams)} g` : ''}` })),
      button('Find', () => pickFood(m.name, async (food) => { missing = missing.filter((x) => x !== m); await saveTray([...state.tray, { ...guessItem(m, food), swapped: true }]); }), ''),
      button('×', () => { missing = missing.filter((x) => x !== m); openTray(); }, 'round quiet', `Skip ${m.name}`))),
    totals, low,
    photoAsk && tray.some((i) => i.estimate) ? el('p', { className: 'small', textContent: `Worth checking: ${photoAsk}` }) : null,
    mealBox,
    el('div', { className: 'row' }, tray.length ? button('Save as a meal', () => saveMeal(tray), 'quiet slim') : null, button('Clear plate', async () => { missing = []; photoAsk = trayNote = ''; await saveTray([]); $('sheet').close(); }, 'danger slim')),
    tray.length ? el('div', { className: 'actions' }, send) : null);
  draw();
}
// Whether you've moved a guess off the amount it started at.
function amountChanged(i) {
  if (!i.estimate || i.food.waiting) return false;
  const now = i.byWeight ? d.itemGrams(i) : i.qty * i.food.servings[i.unit].factor / i.food.servings[0].factor;
  return Math.abs(now - i.shown) > (i.byWeight ? 0.5 : 0.005);
}
// One food on the plate, with its amount in a box you can change right there.
function trayLine(i, drawTotals) {
  const kcal = el('span', { className: 'kcal-of' });
  const lesson = el('p', { className: 'small learns' });
  const unit = i.food.servings[i.unit].label;
  const shown = (qty) => String(Math.round(qty * 100) / 100);
  const box = number(shown(i.qty));
  box.setAttribute('aria-label', `Amount of ${i.food.name}`);
  const draw = (now) => {
    kcal.textContent = kcalText(d.entryNutrients(now));
    const teaches = amountChanged(now) && d.learn(state.lessons, now) !== state.lessons;
    lesson.hidden = !teaches;
    lesson.textContent = teaches ? `Changed from ${now.byWeight ? `${Math.round(now.shown)} g` : d.amountText({ food: now.food, unit: 0, qty: now.shown })}. The app learns this when you log.` : '';
  };
  const setTo = (qty) => {
    const now = { ...(state.tray.find((x) => x.key === i.key) || i), qty };
    state.tray = state.tray.map((x) => (x.key === i.key ? now : x));
    saveTray(state.tray);
    draw(now);
    drawTotals();
  };
  let start = i.qty;
  const good = () => { const q = num(box); return q > 0 && q < 100000 ? q : null; };
  box.onfocus = () => { start = good() ?? start; box.select(); };
  box.oninput = () => { if (good()) setTo(good()); };
  // Left empty or unreadable: go back to the amount from before this edit.
  box.onblur = () => { if (!good()) { box.value = shown(start); setTo(start); } };
  draw(i);
  return el('div', { className: 'ing' },
    el('button', { type: 'button', className: 'item', onclick: () => editTrayItem(i) }, el('span', {}, i.food.name, i.guess ? el('span', { className: 'small', textContent: i.guess }) : null), kcal),
    el('div', { className: 'row' }, box, button(/^(g|oz|fl oz|serving)$/.test(unit) ? unit : `× ${unit}`, () => editTrayItem(i), 'quiet unit', `Change the unit for ${i.food.name}, now ${unit}`),
      i.estimate ? button('Swap', () => pickFood(i.asked, (food) => replaceItem(i, food)), 'quiet', `Swap ${i.food.name} for another food`) : null,
      button('×', async () => { await trayWrite; await saveTray(state.tray.filter((x) => x.key !== i.key)); openTray(); }, 'round quiet', `Remove ${i.food.name}`)),
    lesson);
}
async function editTrayItem(i) {
  await trayWrite;
  const food = await ready(i.food);
  if (!food) return;
  const now = state.tray.find((x) => x.key === i.key) || i;
  amountSheet(now.food, {
    unit: now.unit, qty: now.qty, label: 'Done', hideMeal: true,
    save: async (unit, qty, m, weighed) => { await saveTray(state.tray.map((x) => (x.key === i.key ? { ...x, food: weighed, unit, qty } : x))); openTray(); },
  });
}
async function replaceItem(i, food) {
  await trayWrite;
  const now = state.tray.find((x) => x.key === i.key) || i;
  // A weight you already typed stays when only the food was wrong.
  const kept = (next) => (now.byWeight && next.byWeight && amountChanged(now) ? { ...next, qty: Math.round(d.itemGrams(now)) } : next);
  await saveTray(state.tray.map((x) => (x.key === i.key ? { ...kept(guessItem({ kind: i.estimate, name: i.asked, said: i.said, grams: i.grams, count: i.count, exact: i.exact, confidence: i.confidence, hidden: i.hidden, photo: i.photo }, food)), swapped: true, key: x.key } : x)));
}

// Choose a food from every source. Used when a photo match is wrong or missing.
function pickFood(query, onPick, { local = false, back = openTray } = {}) {
  const box = el('input', { type: 'search', value: query, spellcheck: false, autocomplete: 'off' });
  box.setAttribute('autocorrect', 'off');
  const list = el('div', { className: 'found' });
  let turn = 0;
  const choose = async (food) => { const full = await ready(food); if (!full) return; await onPick(full); back(); };
  const line = (food, detail) => el('button', { type: 'button', className: 'item', onclick: () => choose(food) }, el('span', {}, food.name, el('span', { className: 'small', textContent: detail })));
  const find = async () => {
    const run = ++turn;
    const q = box.value.trim();
    // Yours come first: saved foods, then ones you logged with Quick add. An empty box lists them all, newest first.
    const logged = d.recents(offered(), 200).map((e) => e.food).filter((f) => f.id.startsWith('quick-'));
    const yours = [...new Map([...state.foods.filter((f) => !f.waiting && (!local || !d.isRemote(f))), ...logged].map((f) => [f.id, f])).values()];
    const own = q ? d.searchOwn(yours, q, local ? 15 : 8) : yours.sort((a, b) => (b.made || 0) - (a.made || 0)).slice(0, 30);
    const seen = new Set(own.map((f) => f.id));
    const basic = q ? d.search(await genericFoods(), q, local ? 15 : 8).filter((f) => !seen.has(f.id)) : [];
    const near = [...own, ...basic].map((f) => line(f, `${perServing(f)} · ${f.source === 'USDA FoodData Central' ? 'USDA' : f.source}`));
    await still();
    if (run !== turn) return;
    if (local) { list.replaceChildren(...near, ...(near.length ? [] : [say('Nothing matches. Try a simpler word, or save it first with My own or a barcode.')])); return; }
    if (q.length < 3) { list.replaceChildren(...near); return; }
    list.replaceChildren(...near, say('Searching more…'));
    await pause(400);
    if (run !== turn) return;
    try {
      const more = (await online(q)).filter((f) => !seen.has('fs-' + f.food_id)).slice(0, 12).map((f) => { const food = d.fromSearch(f); lastResults.set(food.id, f); return line({ ...food, typed: q }, `${perServing(food)} · fatsecret`); });
      await still();
      if (run === turn) list.replaceChildren(...near, ...more, credit());
    } catch (e) { if (run === turn) list.replaceChildren(...near, say(e.message)); }
  };
  box.oninput = find;
  const make = button('Not here? Make a new food', () => newFood(null, null, { name: box.value.trim(), saved: choose, back: () => pickFood(box.value, onPick, { local, back }) }), 'quiet wide');
  subSheet(back, 'Find the right food', box, list, make);
  find();
}

// ---- Photos and descriptions: Gemini names foods and guesses weights; nutrition always comes from a database ----
function guessItem(f, food) {
  const g = d.gramUnit(food);
  // A restaurant's own item is one of that item, not a guessed weight.
  const menu = !!food.name.includes(' · ') && d.isRestaurant(food.name.split(' · ')[0]);
  // Read on the phone: the food's own portion sizes turn "2 cups" into grams.
  const grams = f.amount && !f.vague && g >= 0 ? gramsFor(food, f.amount).grams : f.grams;
  const byWeight = !menu && g >= 0 && grams > 0;
  const by = byWeight && !f.exact ? d.portionFactor(state.lessons, f.kind, f.name, food.id) : 1;
  const count = f.count > 0 ? Math.min(50, f.count) : f.amount?.n > 0 && !f.amount.unit ? f.amount.n : 1;
  const usual = !byWeight && f.kind === 'photo' ? d.usualCount(state.lessons, f.kind, f.name, food.id) : undefined;
  const start = byWeight ? Math.round(grams * by) : usual ?? Math.round(count * 100) / 100;
  const hidden = f.hidden?.length ? `may include ${f.hidden.slice(0, 3).join(', ')}` : '';
  return toItem(food, byWeight ? g : 0, start, {
    estimate: f.kind, byWeight, asked: f.name, said: f.said, grams, count, exact: f.exact, shown: start, confidence: f.confidence, hidden: f.hidden, ...(f.photo ? { photo: f.photo } : {}),
    guess: [f.kind === 'said' ? `“${f.said || f.name}”` : `photo: ${f.name}${f.confidence ? `, ${Math.round(f.confidence * 100)}% sure` : ''}`, by === 1 ? '' : `${by > 1 ? 'raised' : 'lowered'} from ${Math.round(grams)} g, going by your corrections`, usual ? 'the amount you set last time' : '', hidden].filter(Boolean).join(' · '),
  });
}
const localFood = async (id) => [...state.foods, ...offered().map((e) => e.food), ...await genericFoods()].find((x) => x.id === id) || null;
// The food you swapped in last time, if you've corrected this one before.
async function taughtFood(f) {
  const pick = d.lessonFor(state.lessons, f.kind, f.name)?.pick;
  if (!pick) return null;
  if (!d.isRemote(pick)) return localFood(pick.id);
  if (stale([pick]).length) { try { await fetchDetails([pick]); } catch { return null; } }
  return details.has(pick.id) ? d.fillFood(pick, details) : null;
}
async function matchFood(f) {
  const taught = await taughtFood(f);
  if (taught) return taught;
  const past = d.recents(offered(), 200).map((e) => e.food).filter((x) => !x.waiting);
  const near = d.search([...state.foods.filter((x) => !x.waiting), ...past], f.name, 5).map((food) => ({ food, score: d.relevance(f.name, { name: food.name, boost: 0.5 }) }));
  near.push(...d.search(await genericFoods(), f.name, 10).map((food) => ({ food, score: d.relevance(f.name, { name: food.name, boost: 0.2 }) })));
  if (await connected()) {
    try {
      const found = await online(f.name);
      found.forEach((x) => lastResults.set('fs-' + x.food_id, x));
      near.push(...scored(f.name, found).filter(({ f: x }) => d.covers(f.name, { name: x.food_name, brand: x.brand_name })).map(({ f: x, score }) => ({ food: { ...d.fromSearch(x), typed: f.name }, score })));
    } catch { /* the phone's own foods still work */ }
  }
  const best = near.sort((a, b) => b.score - a.score)[0]?.food;
  if (!best) return null;
  if (d.isRemote(best)) {
    try { await fetchDetails([best]); } catch { return null; }
    if (!details.has(best.id)) return null;
    return d.fillFood({ id: best.id, typed: best.typed }, details);
  }
  return best;
}
async function place(foods, question = '', note = '') {
  const seen = foods.filter((f) => f.name).slice(0, 12);
  if (!seen.length) return 0;
  const matched = await Promise.all(seen.map(matchFood));
  missing = seen.filter((_, i) => !matched[i]);
  photoAsk = question;
  trayNote = note;
  await saveTray([...state.tray, ...seen.flatMap((f, i) => (matched[i] ? [guessItem(f, matched[i])] : []))]);
  openTray();
  return seen.length;
}
export async function fromPhoto({ foods = [], question }, picture) {
  let photo;
  // A full phone shouldn't stop you logging the food.
  if (picture && foods.length) try { photo = await keepPhoto(picture); } catch { toast('The photo couldn’t be saved, but the foods are here.'); }
  return place(foods.map((f) => ({ ...f, kind: 'photo', photo })), question);
}

// A meal in your own words, typed or dictated. If Google can't help, the phone reads it alone.
async function describeMeal(text) {
  let got = null;
  try {
    got = await api('/describe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  } catch (e) {
    const parts = splitMeal(text);
    if (!parts.length) throw e;
    return place(parts.map((p) => ({ ...p, kind: 'said', exact: !p.vague && !!p.amount.unit })), '', 'Google wasn’t available, so the app read this by itself. Check each food and amount.');
  }
  const foods = (got.foods || []).map((f) => ({ kind: 'said', name: String(f.name || ''), said: String(f.said || ''), count: Number(f.count), grams: Number(f.grams), exact: !!f.stated }));
  return place(foods, got.question);
}
async function runDescribe(text, out, controls = []) {
  if (!text) { out.textContent = 'Say what you ate first.'; return false; }
  controls.forEach((c) => { c.disabled = true; });
  document.activeElement?.blur();
  out.textContent = 'Working out the foods…';
  try {
    const count = await describeMeal(text);
    out.textContent = count ? '' : 'No food found in that. Try listing the foods with commas.';
    return !!count;
  } catch (e) { out.textContent = e.message; return false; } finally { controls.forEach((c) => { c.disabled = false; }); }
}

function quickAdd(kcal) {
  const boxes = [['kcal', 'Calories'], ['protein', 'Protein (g)'], ['carbs', 'Carbs (g)'], ['fat', 'Fat (g)']].map(([k, label]) => [k, number(k === 'kcal' ? kcal : ''), label]);
  const name = el('input', { placeholder: 'Optional' });
  const error = el('p', { className: 'small' });
  const make = () => {
    const n = d.clean(Object.fromEntries(boxes.map(([k, box]) => [k, num(box)])));
    if (n.kcal === undefined || n.kcal > 10000) { error.textContent = 'Enter the calories.'; return null; }
    return d.quickFood(n, name.value.trim());
  };
  sheet('Quick add', el('div', { className: 'grid' }, boxes.map(([, box, label]) => field(label, box))), field('Name', name), error,
    el('div', { className: 'row' }, button(`Log to ${meal}`, async () => { const f = make(); if (!f) return; $('sheet').close(); $('find').value = ''; await log(f, 0, 1); }, ''),
      button('Add to plate', async () => { const f = make(); if (!f) return; $('sheet').close(); $('find').value = ''; await trayAdd(toItem(f)); drawFinder(); })));
  if (!kcal) boxes[0][1].focus();
}

// Amount sheet, used for a new entry and for editing one.
// Grams in some number of servings, or 100 g for a food with no other size.
function servingGrams(food, count = 1) {
  const grams = food.servings[0].label === 'g' ? 100 * count : d.itemGrams({ food, unit: 0, qty: count });
  return grams < 100 ? Math.round(grams * 10) / 10 : Math.round(grams);
}

function amountSheet(food, { unit = 0, qty, inMeal = meal, label = 'Log', hideMeal, replacing, save, also, star, top, onDay = date, extra = [] }) {
  // Grams are always offered. If the weight isn't known yet, picking grams asks for it once.
  const base = food;
  const needsWeight = food.id !== 'water' && d.gramUnit(food) < 0;
  const gramsAt = needsWeight ? food.servings.length : d.gramUnit(food);
  const named = (s, i) => (i || food.id === 'water' || s.label === 'g' ? s.label : /serving/i.test(s.label) ? s.label.replace(/^1 /, '') : `serving (${s.label})`);
  const unitBox = select([...food.servings.map((s, i) => [i, named(s, i)]), ...(needsWeight ? [[gramsAt, 'g']] : [])], unit);
  const qtyBox = number(d.round(qty ?? (food.servings[unit].label === 'g' ? 100 : 1)));
  if (qty) qtyBox.value = Math.round(qty * 100) / 100;
  const weighBox = number();
  const weigh = field(`How many grams is ${/^\d/.test(food.servings[0].label) ? '' : '1 '}${food.servings[0].label}?`, weighBox);
  weigh.hidden = true;
  let lastUnit = unit;
  const mealBox = seg(d.MEALS.map((m) => [m, m]), d.MEALS.includes(inMeal) ? inMeal : mealNow(), 'Meal');
  const preview = el('div', { className: 'preview' });
  const share = el('div', { className: 'gauges two' });
  const grams = (v) => (v < 10 ? d.round(v) : Math.round(v)).toLocaleString();
  const draw = () => {
    if (!food.servings[unitBox.value]) { preview.replaceChildren(el('span', 'Enter the weight below to use grams.')); share.replaceChildren(); return; }
    const n = d.scale(food.nutrients, (num(qtyBox) || 0) * food.servings[unitBox.value].factor);
    const day = d.totals(dayEntries(onDay).filter((e) => e.id !== replacing)).sum.kcal || 0;
    const target = targetsFor(onDay) || {};
    const left = target.kcal && n.kcal !== undefined ? Math.round(target.kcal - day - n.kcal) : null;
    const energy = MACROS.map(([k, , per]) => (n[k] || 0) * per);
    const all = energy.reduce((x, y) => x + y, 0);
    preview.replaceChildren(...(food.id === 'water' ? [el('strong', `${whole(n.water)} fl oz`)] : [
      el('div', { className: 'facts' }, el('span', { className: 'plate' }, plate(n), el('strong', {}, n.kcal === undefined ? '?' : whole(n.kcal), el('small', 'cal'))),
        el('div', {}, MACROS.map(([k, label], i) => el('p', { className: k }, el('b', `${label}${all ? ` (${Math.round((energy[i] / all) * 100)}%)` : ''}`), ` ${grams(n[k] || 0)} g`)))),
      ...(n.kcal === undefined ? [el('span', 'This food doesn’t list its calories.')] : left === null ? [] : [el('span', left < 0 ? `${whole(-left)} over for the day` : `Leaves ${whole(left)} for the day`)])]));
    // What this amount adds to the day, like the Today bars. A dashed line means the source has no figure.
    share.replaceChildren(...d.NUTRIENTS.filter(([k]) => k !== 'water').map(([k, label, unit]) => {
      const goal = target[k] || d.DAILY_VALUES[k];
      const has = k in n;
      return el('div', { className: `gauge${has ? '' : ' none'}` }, el('span', {}, el('b', SHORT[k] || label), el('span', `${grams(n[k] || 0)}${unit ? ` ${unit}` : ''}${has && goal ? ` · ${Math.round((n[k] / goal) * 100)}%` : ''}`)), has ? bar(d.tone(k, n[k], goal), n[k], goal) : el('i'));
    }));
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
  // Typing replaces the amount, so there's nothing to clear first.
  qtyBox.onfocus = () => setTimeout(() => qtyBox.select(), 0);
  // Sizes this food comes in, then half and double of whatever is in the box.
  const set = (to, amount) => { unitBox.value = to; pick(); qtyBox.value = amount; draw(); };
  const tidy = (v) => Math.round(v * 100) / 100;
  const sizes = base.servings.map((s, i) => [s, i]).filter(([s]) => !/^(g|oz)$/.test(s.label)).slice(0, 3);
  const quick = food.id === 'water' ? [8, 12, 16, 24].map((n) => button(`${n} oz`, () => { qtyBox.value = n; draw(); }, 'chip'))
    : [...(sizes.length ? sizes.map(([s, i]) => button(/^\d/.test(s.label) ? s.label : `1 ${s.label}`, () => { const g = d.gramUnit(food); if (g >= 0) set(g, tidy(Math.round(d.itemGrams({ food, unit: i, qty: 1 }) * 10) / 10)); else set(i, 1); }, 'chip')) : [50, 100, 200].map((n) => button(`${n} g`, () => set(d.gramUnit(food), n), 'chip'))),
      button('½', () => { qtyBox.value = tidy((num(qtyBox) || 0) / 2); draw(); }, 'chip', 'Half this amount'), button('2×', () => { qtyBox.value = tidy((num(qtyBox) || 0) * 2); draw(); }, 'chip', 'Double this amount')];
  draw();
  const act = (run) => async () => {
    const q = num(qtyBox);
    if (!food.servings[unitBox.value]) { weighBox.focus(); return; }
    if (!(q > 0 && q < 100000)) { qtyBox.focus(); return; }
    $('sheet').close();
    // Remember a newly entered weight for next time.
    const saved = food !== base && state.foods.find((f) => f.id === food.id);
    if (saved) await put('foods', { ...saved, servings: food.servings, weight: food.weight });
    await run(Number(unitBox.value), q, mealBox.value, food);
  };
  const go = button('', act(save), 'go');
  const name = () => { go.textContent = label === 'Log' && food.id !== 'water' ? `Log to ${mealBox.value}` : label; };
  mealBox.onchange = name;
  name();
  sheet({ title: food.name, note: food.source, side: star }, top,
    food.brief ? el('p', { className: 'small', textContent: `Calories and macros only.${food.why ? ` ${food.why}` : ''}` }) : null,
    preview, el('div', { className: 'pair amount' }, field('Amount', qtyBox), field('Unit', unitBox)), weigh, el('div', { className: 'chips quickly' }, quick), hideMeal || food.id === 'water' ? null : mealBox,
    extra.some(Boolean) ? el('div', { className: 'row extras' }, extra) : null,
    food.id === 'water' ? null : [el('h3', targetsFor(onDay)?.kcal ? 'Share of your day' : 'Nutrients'), share],
    el('div', { className: 'actions' }, also ? button(also.label, act(also.save)) : null, go));
}

// Opens the sheet straight away, so a tap always shows something, even with the keyboard up.
async function ready(food) {
  document.activeElement?.blur();
  // A search row holds only an id. Details already on the phone still have to be filled in.
  if (!d.isRemote(food) || !stale([food]).length) return d.fillFood(food, details);
  const message = el('p', 'Getting the details…');
  const box = sheet(food.name, message);
  let why;
  try { why = await fetchDetails([food]); await load(); } catch (e) { message.textContent = `Couldn’t open this one. ${e.message}`; return null; }
  // Closed while it was loading: you changed your mind.
  if (!box.open || !message.isConnected) return null;
  if (!details.has(food.id)) { message.textContent = 'fatsecret has no details for this one. Try another result.'; return null; }
  return { ...d.fillFood(food, details), why };
}

function starButton(food, on) {
  const b = button(on ? '★' : '☆', async () => {
    const saved = state.foods.find((f) => f.id === food.id) || food;
    on = !saved.favorite;
    await put('foods', { ...saved, favorite: on });
    b.textContent = on ? '★' : '☆';
    b.setAttribute('aria-pressed', String(on));
    await changed();
  }, 'round quiet star', 'Favorite');
  b.setAttribute('aria-pressed', String(!!on));
  return b;
}

export async function addFood(asked, onDone) {
  let food;
  try { food = await ready(asked); } catch (e) { sheet('Something went wrong', el('p', e.message)); return; }
  if (!food) return;
  const last = d.recents(state.entries, 1000).find((e) => e.food.id === food.id);
  const fav = state.foods.find((f) => f.id === food.id)?.favorite;
  // Grams first, filled in with your last amount or one serving. With no known weight, use servings.
  const before = last && food.servings[last.unit] ? { unit: last.unit, qty: last.qty } : { unit: 0 };
  const g = d.gramUnit(food);
  const inGrams = before.qty ? Math.round(d.itemGrams({ food, ...before }) * 10) / 10 : g >= 0 && servingGrams(food);
  amountSheet(food, {
    ...(g >= 0 ? { unit: g, qty: inGrams } : before),
    save: async (unit, qty, m, weighed) => { meal = m; await log(weighed, unit, qty, m); onDone?.(); },
    also: { label: 'Add to plate', save: async (unit, qty, m, weighed) => { meal = m; await trayAdd(toItem(weighed, unit, qty)); drawFinder(); onDone?.(); } },
    star: starButton(food, fav),
    extra: [food.recipe ? button('Edit recipe', () => recipeSheet(structuredClone(food.recipe)), 'quiet slim') : null,
      isMine(food) && state.foods.some((f) => f.id === food.id) ? button('Delete', () => deleteFood(food), 'danger slim', `Delete ${food.name}`) : null],
  });
}

const isMine = (food) => food.source.startsWith('My ');
async function deleteFood(food) {
  const row = state.foods.find((f) => f.id === food.id);
  if (!row || !confirm(`Delete ${row.recipe ? 'the recipe ' : ''}“${row.name}”? Days you already logged it stay as they are.`)) return;
  const { lessons } = state;
  const goneBefore = (await store.get('gone')) || [];
  const draft = unfinished?.id === row.id ? unfinished : null;
  $('sheet').close();
  await store.set('gone', [...new Set([...goneBefore, row.id])]);
  await store.set('lessons', d.withoutFood(lessons, row.id));
  await store.remove('foods', row.id);
  if (draft) await keepDraft(null);
  await changed();
  drawLessons();
  toast(`Deleted ${row.name}.`, async () => {
    await put('foods', row);
    await store.set('gone', goneBefore);
    await store.set('lessons', lessons);
    if (draft) await keepDraft(draft);
    await changed();
    drawLessons();
  });
}

async function editEntry(asked) {
  const food = await ready(asked.food);
  if (!food) { if ($('sheet').open) deleteOnly(asked); return; }
  const e = asked.food === food ? asked : state.entries.find((x) => x.id === asked.id);
  if (!e) return;
  const isWater = e.meal === 'Water';
  const src = e.photo ? await pictureOf(e.photo) : null;
  amountSheet(e.food, {
    top: src ? el('button', { type: 'button', className: 'shot-button', ariaLabel: 'See the whole photo and everything in it', onclick: () => photoSheet(e.photo, () => editEntry(e)) }, el('img', { className: 'shot low', src, alt: 'Your photo of this meal' })) : null,
    unit: e.unit, qty: e.qty, inMeal: e.meal, label: 'Save', replacing: e.id, onDay: e.date,
    save: async (unit, qty, m, food) => { await put('entries', { ...e, food, unit, qty, meal: isWater ? 'Water' : m }); await changed(); },
    also: isWater ? null : { label: 'Swap food', save: (unit, qty, m, food) => swapEntry({ ...e, food, unit, qty, meal: m }, e) },
    extra: [isWater ? null : button(e.date === localDate() ? 'Log again' : 'Log today', async () => { $('sheet').close(); await logAll(d.copyEntries([e], localDate()), `Added ${e.food.name} to today’s ${e.meal}.`); }, 'quiet slim'), button('Delete', async () => { $('sheet').close(); await deleteEntry(e); }, 'danger slim')],
  });
}

// Replace a food already in the diary. If a photo or description picked it, the next one uses your choice.
function swapEntry(e, original) {
  let picked = false;
  pickFood(e.asked || e.food.typed || e.food.name.split(',')[0], (food) => {
    picked = true;
    const g = d.gramUnit(food);
    const weight = d.itemGrams(e);
    // The weight carries over when both foods have one. Otherwise start at one serving.
    const amount = g >= 0 && weight > 0 ? { unit: g, qty: Math.round(weight * 10) / 10 } : { unit: 0, qty: food.servings[0].label === 'g' ? 100 : 1 };
    amountSheet(food, {
      ...amount, inMeal: e.meal, label: 'Swap', replacing: e.id, onDay: e.date,
      save: async (unit, qty, m, full) => {
        const before = state.lessons;
        const lessons = d.learnSwap(before, original, full);
        if (lessons !== before) await store.set('lessons', lessons);
        await put('entries', { ...e, food: full, unit, qty, meal: m, serving: undefined });
        await changed();
        drawLessons();
        toast(lessons === before ? `Swapped to ${full.name}.` : `Swapped to ${full.name}. The next ${e.estimate === 'said' ? 'description' : 'photo'} will use it too.`, async () => {
          await store.set('lessons', before);
          await put('entries', original);
          await changed();
          drawLessons();
        });
      },
    });
  }, { back: () => { if (!picked) editEntry(original); } });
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
let tab = 'usual';
// My foods shows × in place of + while you're deleting.
let pruning = false;
async function genericFoods() {
  if (generic) return generic;
  try {
    const res = await fetch('data/generic.json');
    if (!res.ok) throw new Error();
    generic = (await res.json()).map(d.fromGeneric);
  } catch { return []; }
  return generic;
}

const servingFacts = (food) => { const s = food.servings?.[0]; return !s || food.nutrients?.kcal === undefined || food.waiting ? null : { kcal: food.nutrients.kcal * s.factor * (s.label === 'g' ? 100 : 1), per: s.label === 'g' ? '100 g' : s.label }; };
const perServing = (food) => { const f = servingFacts(food); return f ? `${whole(f.kcal)} cal, ${f.per}` : ''; };
// + puts a food on your plate and turns into a check; tapping the check takes it off again.
function markPlated(b) {
  const on = state.tray.some((i) => i.food.id === b.dataset.plate);
  b.classList.toggle('on', on);
  b.textContent = on ? '✓' : '+';
  b.setAttribute('aria-label', on ? `Take ${b.dataset.name} off your plate` : `Put ${b.dataset.name} on your plate`);
}
function foodRow(food, detail, quick, kcal = servingFacts(food)?.kcal) {
  const plus = button('+', async () => {
    plus.disabled = true;
    if (state.tray.some((i) => i.food.id === food.id)) { await trayWrite; await saveTray(state.tray.filter((i) => i.food.id !== food.id)); } else await (quick ? quick() : trayAddFood(food));
    plus.disabled = false;
  }, 'round quiet plus');
  plus.dataset.plate = food.id;
  plus.dataset.name = food.name;
  markPlated(plus);
  return el('div', { className: 'pair' },
    el('button', { type: 'button', className: 'item', onclick: () => addFood(food) }, el('span', {}, el('span', { className: 'name', textContent: food.name }), el('span', { className: 'small', textContent: detail || [servingFacts(food)?.per, sourceName(food)].filter(Boolean).join(' · ') })), kcal === undefined ? null : el('span', {}, whole(kcal), quietly(' calories'))), plus);
}

const credit = () => el('p', { className: 'small' }, el('a', { href: 'https://platform.fatsecret.com', rel: 'noreferrer', textContent: 'Powered by fatsecret Platform API' }));
const asked = new Map();
// Restaurant mode points the same search box at restaurants only, or at one restaurant's menu.
let dining = false;
let chain = null;
// On a menu, show only what fits the rest of the day.
let onlyFits = false;
// Set while showing what to order near you. Nothing in it is saved.
let near = null;
const myChains = async () => (await store.get('chains')) || [];
const say = (text) => el('p', { className: 'small', textContent: text });

async function online(query, { many = false, page = 0 } = {}) {
  const key = `${query}|${many}|${page}`;
  if (!asked.has(key)) asked.set(key, (await api(`/restaurant?q=${encodeURIComponent(query)}${many ? '&many' : ''}${page ? `&page=${page}` : ''}`)).foods);
  return asked.get(key);
}
const connected = async () => !!((await store.get('url')) && (await store.get('code')));

const menuFacts = (f) => { const n = d.fromSearch(f).nutrients; return { ...n, per: /^Per (.+?) - /.exec(f.food_description)?.[1] || '' }; };
const fitsLeft = (f) => { const left = leftNow(); const n = menuFacts(f); return !onlyFits || !left || (n.kcal <= left.kcal && !/^\d+\s?(g|ml)$/.test(n.per)); };
function remoteRow(f, typed) {
  lastResults.set('fs-' + f.food_id, f);
  const kcal = /Calories: ([\d.]+)/.exec(f.food_description)?.[1];
  const per = /^Per (.+?) - /.exec(f.food_description)?.[1];
  const name = chain ? f.food_name : [f.brand_name, f.food_name].filter(Boolean).join(' · ');
  return foodRow({ id: 'fs-' + f.food_id, name, typed, source: 'fatsecret' }, [per, chain && onlyFits && `${whole(menuFacts(f).protein)} g protein`, 'fatsecret'].filter(Boolean).join(' · '), undefined, kcal ? Number(kcal) : undefined);
}
// FatSecret lists popular foods first, so an early place counts a little.
const scored = (q, list) => list.map((f, i) => ({ score: d.relevance(q, { name: f.food_name, brand: f.brand_name, boost: 0.3 * (1 - i / list.length) }), f }));
const unique = (list) => [...new Map(list.map((f) => [f.food_id, f])).values()];

// Rows moving under a finger get mis-tapped, so taps pause for a moment after the list changes.
function settle(out) {
  out.classList.add('settling');
  setTimeout(() => out.classList.remove('settling'), 350);
}

// While a finger is on the list it must not be redrawn: the row under it would vanish and the tap
// would be lost. iOS makes this common, because a tap also commits a pending autocorrection.
let finger = 0;
async function still() { while (finger) await pause(40); }
function watchFinger() {
  let timer;
  const lift = (wait) => { clearTimeout(timer); timer = setTimeout(() => { finger = 0; }, wait); };
  addEventListener('pointerdown', (e) => { if (e.target.closest?.('#results, #sheet')) { clearTimeout(timer); finger = 1; } });
  // The click follows the lift, so wait for it.
  addEventListener('pointerup', () => lift(400));
  addEventListener('pointercancel', () => lift(0));
  addEventListener('click', () => lift(0));
}

// Everything in one list, best match first. Foods on the phone show at once; online ones join in.
async function searchAll(q, run, out) {
  const mine = d.searchOwn(state.foods, q);
  const seen = new Set(mine.map((f) => f.id));
  const past = d.search(d.recents(offered()).map((e) => e.food), q).filter((f) => !seen.has(f.id));
  past.forEach((f) => seen.add(f.id));
  const usda = d.search(await genericFoods(), q);
  await still();
  if (run !== finderRun) return;
  const local = [...[...mine, ...past].map((f) => ({ score: d.relevance(q, { name: f.name, boost: 0.6 }), row: () => foodRow(f) })),
    ...usda.map((f) => ({ score: d.relevance(q, { name: f.name, boost: 0.2 }), row: () => foodRow(f) }))];
  const number = /^\d{2,4}$/.test(q) ? [el('button', { type: 'button', className: 'item', onclick: () => quickAdd(Number(q)) }, el('span', {}, `Quick add ${q} cal`, el('span', { className: 'small', textContent: 'Just the calories, plus macros if you know them' })))] : [];
  // A whole meal typed into the search box can go straight to the plate.
  const meals = (await connected()) && soundsLikeMeal(q) ? [el('button', { type: 'button', className: 'item', onclick: async (e) => {
    const line = e.currentTarget.querySelector('.small');
    if (await runDescribe(q, line, [e.currentTarget])) { $('find').value = ''; drawFinder(); }
  } }, el('span', {}, 'Put this meal on your plate', el('span', { className: 'small', textContent: `Reads “${q}” as separate foods` })), el('span', '›'))] : [];
  if (run !== finderRun) return;
  const show = (list, ...after) => out.replaceChildren(...number, ...meals, ...list.sort((x, y) => y.score - x.score).slice(0, 40).map((x) => x.row()), ...after);
  const missing = generic ? [] : [say('The basic food list couldn’t load.')];
  if (q.length < 3 || !(await connected())) {
    if (run === finderRun) show(local, ...missing, say(q.length < 3 ? '' : 'Connect your helper in Settings to search restaurants and brands too.'));
    return;
  }
  show(local, ...missing, say('Searching more…'));
  if (!asked.has(`${q}|false|0`)) await pause(450);
  if (run !== finderRun) return;
  let found;
  try { found = await online(q); } catch (e) {
    await still();
    if (run === finderRun) show(local, ...missing, say(`Couldn’t search restaurants and brands. ${e.message}`));
    return;
  }
  await still();
  if (run !== finderRun) return;
  const all = [...local, ...scored(q, found.filter((f) => !seen.has('fs-' + f.food_id))).map(({ score, f }) => ({ score, row: () => remoteRow(f, q) }))];
  show(all, ...missing, ...(all.length ? [] : [say('No matches. Scan its barcode, or tap My own.')]), ...(found.length ? [credit()] : []));
  settle(out);
}
const pause = (ms) => new Promise((ok) => { setTimeout(ok, ms); });

// A dish at any restaurant: your own places first, plus a wider search with grocery brands removed.
async function searchRestaurants(q, run, out) {
  const own = await myChains();
  const menus = d.chainsLike(q, own);
  const open = (name, text) => el('button', { type: 'button', className: 'item', onclick: () => pickChain(name) }, el('span', {}, text, el('span', { className: 'small', textContent: 'Open the menu' })), el('span', '›'));
  const top = menus.map((c) => open(c, c));
  const other = open(q, `Look for a restaurant called “${q}”`);
  out.replaceChildren(...top, say('Searching restaurants…'));
  await pause(450);
  if (run !== finderRun) return;
  const near = own.length ? own.slice(0, 4) : ['McDonald\'s', 'Chipotle', 'Subway', 'Taco Bell'];
  const searches = await Promise.allSettled([online(q, { many: true }), ...(menus.length ? [] : near.map((c) => online(`${c} ${q}`)))]);
  await still();
  if (run !== finderRun) return;
  const good = searches.filter((r) => r.status === 'fulfilled').flatMap((r) => r.value);
  if (!good.length && searches.every((r) => r.status === 'rejected')) { out.replaceChildren(...top, say(searches[0].reason.message)); return; }
  const found = unique(good).filter((f) => d.isRestaurant(f.brand_name, own));
  const close = found.filter((f) => d.covers(q, { name: f.food_name, brand: f.brand_name }));
  const list = scored(q, close).sort((x, y) => y.score - x.score);
  out.replaceChildren(...top, ...list.slice(0, 60).map(({ f }) => remoteRow(f, q)), ...(list.length ? [] : [say('No restaurant dishes match that.')]), ...(menus.length ? [] : [other]), ...(list.length ? [credit()] : []));
  settle(out);
}

// One restaurant's menu. It keeps loading as you scroll, and typing narrows it.
let watcher;
async function showMenu(q, run, out) {
  const place = chain;
  const items = [];
  const list = el('div');
  const foot = el('div', {}, say('Loading the menu…'));
  out.replaceChildren(list, foot);
  const take = (foods) => {
    const have = new Set(items.map((f) => f.food_id));
    const fresh = foods.filter((f) => d.sameChain(f.brand_name, place) && !have.has(f.food_id));
    items.push(...fresh);
    return fresh;
  };
  const none = () => say(`fatsecret has nothing for ${place}${q ? ` matching “${q}”` : ''}. Try other words, a photo, or My own.`);
  if (q) {
    await pause(asked.has(`${place} ${q}|true|0`) ? 0 : 450);
    if (run !== finderRun) return;
    take(await online(`${place} ${q}`, { many: true }));
    // Anything already loaded from the menu can match too.
    for (let p = 0; asked.has(`${place}|true|${p}`); p++) take(asked.get(`${place}|true|${p}`));
    if (run !== finderRun) return;
    const hits = scored(q, items.filter((f) => d.covers(q, { name: f.food_name }))).sort((x, y) => y.score - x.score);
    list.replaceChildren(...hits.filter(({ f }) => fitsLeft(f)).map(({ f }) => remoteRow(f, `${place} ${q}`)));
    foot.replaceChildren(...(hits.length ? [credit()] : [none()]));
    return;
  }
  let page = 0;
  let busy = false;
  const more = async () => {
    if (busy) return;
    busy = true;
    try {
      const foods = await online(place, { many: true, page });
      if (run !== finderRun) return;
      const fresh = take(foods);
      list.append(...fresh.filter(fitsLeft).map((f) => remoteRow(f, place)));
      page += 1;
      const done = foods.length < 50 || !fresh.length || page > 9;
      foot.replaceChildren(...(done ? [items.length ? say(onlyFits ? `${list.childElementCount} of ${items.length} items fit` : `${items.length} items`) : none(), credit()] : [say('Loading more…')]));
      if (done) { watcher?.disconnect(); return; }
    } catch (e) {
      if (run === finderRun) foot.replaceChildren(say(e.message), button('Try again', () => { foot.replaceChildren(say('Loading…')); more(); }));
      return;
    } finally { busy = false; }
    // Watching again reports straight away if the end is still on screen.
    watcher.unobserve(foot);
    watcher.observe(foot);
  };
  watcher = new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting)) more(); }, { rootMargin: '600px' });
  watcher.observe(foot);
}

async function drawChains() {
  const box = $('tool-restaurant');
  $('find').placeholder = chain ? `Search ${chain}` : dining ? 'Restaurant or dish' : 'Search any food';
  if (chain) {
    const left = leftNow();
    const fits = left && left.kcal >= 50 ? button(`Only what fits: ${whole(left.kcal)} cal left`, () => { onlyFits = !onlyFits; drawChains(); drawFinder(); }, 'chip') : null;
    fits?.setAttribute('aria-pressed', String(onlyFits));
    if (!fits) onlyFits = false;
    box.replaceChildren(el('div', { className: 'pair' }, el('h2', chain), button(near ? 'Near me' : 'All restaurants', () => pickChain(null))), ...(fits ? [el('div', { className: 'chips fits' }, fits)] : []));
    return;
  }
  if (near) {
    const miles = [1, 3, 5, 10].map((n) => {
      const b = button(`${n} mi`, () => { near = { ...near, miles: n, places: null, more: 0, finding: null, loading: null }; drawChains(); drawFinder(); }, 'chip');
      b.setAttribute('aria-pressed', String(near.miles === n));
      return b;
    });
    const whole = [[false, `For ${meal.toLowerCase()}`], [true, 'All I have left']].map(([all, text]) => {
      const b = button(text, () => { near.all = all; drawChains(); drawFinder(); }, 'chip');
      b.setAttribute('aria-pressed', String(near.all === all));
      return b;
    });
    box.replaceChildren(el('div', { className: 'pair' }, el('h2', 'Near me'), button('All restaurants', () => { near = null; drawChains(); drawFinder(); })),
      el('div', { className: 'chips fits', role: 'group', ariaLabel: 'Distance' }, miles), el('div', { className: 'chips fits', role: 'group', ariaLabel: 'Amount' }, whole));
    return;
  }
  const own = await myChains();
  // Something else may have been opened meanwhile.
  if (near || chain) return;
  const names = [...own, ...d.CHAINS.filter((c) => !own.some((m) => m.toLowerCase() === c.toLowerCase()))];
  box.replaceChildren(button('What fits near me', startNear, 'wide near-me'), el('div', { className: 'chips' }, names.map((c) => button(c, () => pickChain(c), 'chip'))));
}

// ---- Near me: what to order at restaurants around you ----
function startNear() {
  near = { miles: 3, all: false, places: null, menus: new Map(), more: 0 };
  $('find').value = '';
  drawChains();
  drawFinder();
}
const whereAmI = () => new Promise((ok, no) => {
  if (!navigator.geolocation) { no(new Error('This phone didn’t offer a location.')); return; }
  navigator.geolocation.getCurrentPosition(({ coords }) => ok({ lat: coords.latitude, lon: coords.longitude }),
    (e) => no(new Error(e.code === 1 ? 'Location is off for this app. On your iPhone, go to Settings, Privacy & Security, Location Services, then Safari Websites, and choose While Using. Then try again.' : 'Couldn’t find where you are. Try again in a moment.')),
    { timeout: 20000, maximumAge: 300000 });
});
// Menus come a few at a time. One that fails is left out unless they all do.
async function loadMenus(chains, menus, step) {
  const queue = chains.filter((c) => !menus.has(c.chain));
  let why;
  let done = chains.length - queue.length;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let c; (c = queue.shift());) {
      try { menus.set(c.chain, (await online(c.chain, { many: true })).filter((f) => d.sameChain(f.brand_name, c.chain))); } catch (e) { why ??= e; }
      step(++done);
    }
  }));
  if (why && !chains.some((c) => menus.has(c.chain))) throw why;
}
// Puts an order on your plate, in the serving its calories were quoted for.
async function trayOrder(order) {
  const foods = [...new Set(order.parts)].map((p) => ({ id: 'fs-' + p.f.food_id, typed: order.chain, source: 'fatsecret' }));
  try { const old = stale(foods); if (old.length) await fetchDetails(old); } catch (e) { toast(e.message); return; }
  const items = [...new Set(order.parts)].flatMap((p, i) => {
    if (!details.has(foods[i].id)) return [];
    const food = d.fillFood(foods[i], details);
    const off = (s) => Math.abs((food.nutrients.kcal || 0) * s.factor - p.kcal);
    const unit = food.servings.reduce((best, s, n) => (!/^(g|oz)$/.test(s.label) && off(s) < off(food.servings[best]) ? n : best), 0);
    return [toItem(food, unit, order.parts.filter((x) => x === p).length)];
  });
  if (!items.length) { toast('fatsecret has no details for that one.'); return; }
  await saveTray([...state.tray, ...items]);
  await drawFinder();
}
function orderRow(order) {
  const foods = [...new Set(order.parts)];
  const count = (p) => order.parts.filter((x) => x === p).length;
  const name = foods.map((p) => (count(p) > 1 ? `${count(p)} × ` : '') + p.name).join(' + ');
  const open = () => {
    if (order.parts.length === 1) { addFood({ id: 'fs-' + foods[0].f.food_id, name: `${order.chain} · ${name}`, typed: order.chain, source: 'fatsecret' }); return; }
    sheet(order.chain, foods.map((p) => row(`${count(p) > 1 ? `${count(p)} × ` : ''}${p.name}`, `${whole(p.kcal * count(p))} cal`, p.per)),
      el('div', { className: 'preview' }, el('strong', `${whole(order.kcal)} cal`), el('div', { className: 'macros' }, MACROS.map(([k, label]) => el('div', { className: k }, el('span', label), el('strong', `${whole(order[k])} g`))))),
      button('Put on plate', async () => { $('sheet').close(); await trayOrder(order); }, 'wide'));
  };
  return el('div', { className: 'pair' },
    el('button', { type: 'button', className: 'item', onclick: open }, el('span', {}, name, el('span', { className: 'small', textContent: `${whole(order.kcal)} cal · ${whole(order.protein)} g protein · ${whole(order.carbs)} carbs · ${whole(order.fat)} fat` }))),
    button('+', async (e) => { const b = e.currentTarget; b.disabled = true; await trayOrder(order); b.disabled = false; }, 'round quiet', `Put ${name} on your plate`));
}
// The screen can redraw while these run, so the one already going is shared.
const locate = (mine) => (mine.finding ??= (async () => {
  const here = await whereAmI();
  const round = (n) => Math.round(n * 1000) / 1000;
  const { places, source } = await api('/nearby', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lat: round(here.lat), lon: round(here.lon), miles: mine.miles }) });
  Object.assign(mine, { here, at: Date.now(), places, source });
})().finally(() => { mine.finding = null; }));
async function drawNear(run, out) {
  const mine = near;
  const targets = targetsFor(date);
  if (!targets?.kcal) { out.replaceChildren(say('Set your targets in Settings first, then this shows what fits.')); return; }
  const { left, aim: forMeal, later, covered } = d.mealAim(targets, dayEntries(), meal, date === localDate() ? new Date().getHours() : 0, state.tray);
  if (left.kcal < 50) { out.replaceChildren(say('You’re about at your calories for the day, so there’s nothing to suggest.')); return; }
  if (covered && !mine.all) { out.replaceChildren(say(`What you have already covers ${meal.toLowerCase()}. Tap All I have left to see more.`)); return; }
  const aim = mine.all ? left : forMeal;
  const again = (e) => out.replaceChildren(say(e.message), button('Try again', () => { out.replaceChildren(); drawFinder(); }, 'quiet wide'));
  const own = await myChains();
  // Half an hour on, you may be somewhere else.
  if (!mine.places || Date.now() - mine.at > 1800000) {
    out.replaceChildren(say('Finding restaurants near you…'));
    try { await locate(mine); } catch (e) { if (run === finderRun) again(e); return; }
    if (run !== finderRun) return;
  }
  const { chains, others } = d.nearbyChains(mine.places, mine.here, own);
  const inside = chains.filter((c) => c.miles <= mine.miles + 0.1);
  if (!inside.length) { out.replaceChildren(say(`No restaurants with published nutrition within ${mine.miles} mi.${mine.miles < 10 ? ' Try a longer distance.' : ''}`)); return; }
  const some = inside.slice(0, 12 + mine.more);
  if (some.some((c) => !mine.menus.has(c.chain))) {
    const line = say('Checking menus…');
    if (!mine.more) out.replaceChildren(line); else out.lastChild?.replaceWith(line);
    mine.step = (n) => { line.textContent = `Checking menus, ${n} of ${some.length}…`; };
    try { await (mine.loading ??= loadMenus(some, mine.menus, (n) => mine.step(n)).finally(() => { mine.loading = null; })); } catch (e) { if (run === finderRun) again(e); return; }
  }
  await still();
  if (run !== finderRun) return;
  // A meal can run a little past its share, but never past the day.
  const cap = Math.min(left.kcal, mine.all ? left.kcal : aim.kcal * 1.15);
  const rows = some.map((c) => {
    const items = (mine.menus.get(c.chain) || []).map((f) => ({ f, name: f.food_name, ...menuFacts(f) }));
    items.forEach(({ f }) => lastResults.set('fs-' + f.food_id, f));
    return { ...c, picks: d.orders(items, aim, cap, { chain: c.chain }).map((p) => ({ ...p, chain: c.chain })) };
  }).filter((c) => c.picks.length);
  // Best fit leads. Closer places and ones you already use get a small push.
  const rank = (c) => c.picks[0].score - Math.min(c.miles, 10) * 0.02 + (c.mine ? 0.05 : 0);
  rows.sort((a, b) => rank(b) - rank(a));
  const room = later.filter((m) => m !== 'Snacks').map((m) => m.toLowerCase()).join(' and ');
  const head = `${mine.all ? `${whole(aim.kcal)} cal` : `About ${whole(aim.kcal)} cal`}${aim.protein >= 5 ? ` and ${whole(aim.protein)} g protein` : ''}${mine.all ? ' left today' : ` for ${meal.toLowerCase()}`}${!mine.all && room ? `, leaving room for ${room}` : ''}. Best fit first.`;
  const link = (href, textContent) => el('a', { href, textContent, rel: 'noreferrer', target: '_blank' });
  out.replaceChildren(say(head), ...rows.map((c) => el('div', { className: 'near' },
    el('div', { className: 'pair' },
      el('button', { type: 'button', className: 'item', ariaLabel: `${c.chain} menu`, onclick: () => { onlyFits = true; pickChain(c.chain); } }, el('span', {}, el('b', c.chain), el('span', { className: 'small', textContent: [`${c.miles < 0.1 ? 'under 0.1' : c.miles.toFixed(1)} mi`, c.address].filter(Boolean).join(' · ') }))),
      Object.assign(link(`https://maps.apple.com/?${new URLSearchParams({ q: c.chain, ll: `${c.lat},${c.lon}` })}`, 'Map'), { className: 'button quiet', ariaLabel: `${c.chain} in Maps` })),
    c.picks.map(orderRow))),
  ...(rows.length ? [] : [say('Nothing on these menus fits. Try a longer distance, or All I have left.')]),
  ...(inside.length > some.length ? [button(`Check ${Math.min(12, inside.length - some.length)} more places`, () => { mine.more += 12; drawFinder(); }, 'quiet wide')] : []),
  el('p', { className: 'small' }, `Only places with published nutrition are shown.${others ? ` ${others} other${others === 1 ? '' : 's'} nearby can’t be checked.` : ''} Check hours in Maps. Places © `, link('https://www.openstreetmap.org/copyright', 'OpenStreetMap'), ...(mine.source === 'geoapify' ? [', ', link('https://www.geoapify.com/', 'Powered by Geoapify')] : []), '.'), credit());
  settle(out);
}
async function pickChain(name) {
  chain = name;
  $('find').value = '';
  $('find').blur();
  // The ones you use move to the front.
  if (name) await store.set('chains', [name, ...(await myChains()).filter((c) => c !== name)].slice(0, 30));
  await drawChains();
  drawFinder();
}

let finderRun = 0;
let drawnQuery = '';
async function drawFinder() {
  const run = ++finderRun;
  const q = $('find').value.trim();
  drawnQuery = q;
  const out = $('results');
  for (const b of $('meal-pick').children) b.setAttribute('aria-pressed', String(b.textContent === meal));
  for (const b of $('tabs').children) b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
  $('tabs').hidden = dining || !!q;
  watcher?.disconnect();
  if (dining) {
    $('tool-restaurant').hidden = !chain && !!q;
    $('results').parentElement.hidden = !chain && !q && !near;
    if (!chain && !q && !near) { out.replaceChildren(); return; }
    if (!(await connected())) { out.replaceChildren(say('Connect your helper in Settings to search restaurants.')); return; }
    try { await (chain ? showMenu(q, run, out) : q ? searchRestaurants(q, run, out) : drawNear(run, out)); } catch (e) { if (run === finderRun) out.replaceChildren(say(e.message)); }
    return;
  }
  $('results').parentElement.hidden = false;
  if (q) { await searchAll(q, run, out); return; }
  let rows;
  const again = (e, detail = '') => foodRow(e.food, `${d.amountText(e)}${detail}`, () => trayAdd(toItem(e.food, e.unit, e.qty, { serving: e.serving })), d.entryNutrients(e).kcal);
  if (tab === 'fits') {
    await drawFits(run, out);
    return;
  } else if (tab === 'usual') {
    rows = d.usual(offered(), meal, localDate()).map((e) => again(e));
  } else if (tab === 'yesterday') {
    const before = dayEntries(shift(date, -1)).filter((e) => e.meal !== 'Water');
    const same = before.filter((e) => e.meal === meal);
    rows = [...(same.length > 1 ? [button(`Put all of ${meal} on your plate`, () => trayAdd(...same.map((e) => toItem(e.food, e.unit, e.qty, { serving: e.serving }))), 'quiet wide')] : []),
      ...same.map((e) => again(e)), ...before.filter((e) => e.meal !== meal).map((e) => again(e, ` · ${e.meal}`))];
  } else if (tab === 'favorites') {
    rows = state.foods.filter((f) => f.favorite).map((f) => foodRow(f));
  } else if (tab === 'mine') {
    const own = state.foods.filter(isMine).sort((a, b) => a.name.localeCompare(b.name));
    if (!own.length) pruning = false;
    rows = own.length ? [el('div', { className: 'pair owned' }, say(pruning ? 'Tap × to delete.' : `${own.length} saved`), button(pruning ? 'Done' : 'Edit', () => { pruning = !pruning; drawFinder(); }, 'quiet', pruning ? 'Done deleting' : 'Delete foods and recipes')),
      ...own.map((f) => {
        const row = foodRow(f);
        if (pruning) row.lastChild.replaceWith(button('×', () => deleteFood(f), 'round quiet', `Delete ${f.name}`));
        return row;
      })] : [];
  } else {
    rows = state.meals.map((m) => el('div', { className: 'pair' },
      el('button', { type: 'button', className: 'item', onclick: () => mealSheet(m) }, el('span', {}, m.name, el('span', { className: 'small', textContent: `${m.items.length} foods` })), el('span', whole(itemKcal(m.items).sum.kcal))),
      button('+', () => mealToTray(m), 'round quiet plus', `Put ${m.name} on your plate`)));
  }
  out.replaceChildren(...(rows.length ? rows : [say({ usual: 'Foods you log show up here, so the next time takes one tap. Search, scan or describe one to start.', yesterday: 'Nothing was logged the day before.', favorites: 'Tap the star on any food to keep it here.', meals: 'On Today, tap a meal’s name, then Save as a meal.', mine: 'Foods and recipes you make show up here.' }[tab])]));
}

// Foods and meals that fit what's left of the day, best match for your remaining protein first.
const leftNow = () => { const t = targetsFor(date); return t?.kcal ? d.leftover(t, dayEntries(), state.tray.map((i) => ({ ...i, meal: '' }))) : null; };
async function drawFits(run, out) {
  const left = leftNow();
  if (!left) { out.replaceChildren(say('Set your targets in Settings first, then this shows what fits.')); return; }
  const list = await genericFoods();
  if (run !== finderRun) return;
  const simple = d.SIMPLE.map(([name, count]) => [list.find((f) => f.name === name), count]).filter(([f]) => f);
  const rows = d.fitting({ ...state, entries: offered(), simple, meal, today: localDate(), left }).slice(0, 30);
  const head = left.kcal < 50 ? 'You’re about at your calories for the day, so there’s nothing to suggest.'
    : `${whole(left.kcal)} cal${left.protein >= 5 ? ` and ${whole(left.protein)} g protein` : ''} left. These fit, best first.`;
  const plus = (items) => async () => { await trayAdd(...items.map((i) => toItem(i.food, i.unit, i.qty, { serving: i.serving }))); drawFinder(); };
  const about = (r, amount) => [amount, `${whole(r.protein)} g protein`].join(' · ');
  const nearMe = (await connected()) && left.kcal >= 50 ? [button('Restaurants near me', () => { openTool('restaurant'); startNear(); }, 'quiet wide')] : [];
  if (run !== finderRun) return;
  out.replaceChildren(...nearMe, say(head), ...rows.map((r) => (r.meal
    ? el('div', { className: 'pair' }, el('button', { type: 'button', className: 'item', onclick: () => mealSheet(r.meal) }, el('span', {}, r.meal.name, el('span', { className: 'small', textContent: about(r, `${r.items.length} foods`) })), el('span', whole(r.kcal))), button('+', plus(r.items), 'round quiet plus', `Put ${r.meal.name} on your plate`))
    : foodRow(r.items[0].food, about(r, d.amountText(r.items[0])), plus(r.items), r.kcal))));
}

const mealToTray = (m) => trayAdd(...m.items.map((i) => toItem(i.food, i.unit, i.qty, { serving: i.serving })));
function mealSheet(m) {
  sheet(m.name, el('ul', {}, m.items.map((i) => el('li', `${i.food.name}, ${d.amountText(i)}`))),
    el('div', { className: 'row' }, button('Put on plate', async () => { $('sheet').close(); await mealToTray(m); }, ''),
      button('Delete meal', async () => { if (!confirm('Delete this saved meal?')) return; await store.remove('meals', m.id); $('sheet').close(); await changed(); }, 'danger')));
}

// Your own food, typed in or read from a photo of its label.
// Opened from Swap or Find, it goes back there with the food it saved.
export function newFood(barcodeId, photo, { name: called = '', saved, back } = {}) {
  const name = el('input', { value: called });
  const serving = el('input', { value: '1 serving' });
  const weight = number();
  const boxes = d.NUTRIENTS.filter(([k]) => k !== 'water').map(([k, label, unit]) => [k, number(), label + (unit ? ` (${unit})` : '')]);
  const error = el('p', { className: 'small' });
  const out = el('p', { className: 'small', textContent: 'The photo goes to Google’s free Gemini, which copies the numbers for you to check. It isn’t kept.' });
  out.setAttribute('aria-live', 'polite');
  const doubt = el('p', { className: 'hint', hidden: true });
  const picture = el('div', { className: 'label-photo', hidden: true });
  const file = el('input', { type: 'file', accept: 'image/*', hidden: true });
  const more = el('details', {}, el('summary', 'More nutrients'), boxes.slice(4).map(([, box, label]) => field(label, box)));
  const values = () => d.clean(Object.fromEntries(boxes.map(([k, box]) => [k, num(box)])));
  let scanned = false;
  const check = () => {
    doubt.hidden = !scanned || !d.labelDoubt(values());
    doubt.textContent = 'The calories don’t match the protein, carbs and fat, so a number may be misread. Alcohol can cause this too.';
  };
  boxes.forEach(([, box]) => { box.oninput = check; });
  const read = async (chosen) => {
    if (!chosen) return;
    out.classList.remove('bad');
    out.textContent = 'Reading the label…';
    try {
      const image = await shrink(chosen, 1600);
      picture.replaceChildren(el('img', { src: `data:image/jpeg;base64,${image}`, alt: 'Your photo of the label' }));
      picture.hidden = false;
      const got = await api('/label', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image }) });
      if (!out.isConnected) return;
      const found = d.clean(got.numbers || {});
      boxes.forEach(([k, box]) => { box.value = found[k] ?? ''; });
      if (got.name && !name.value.trim()) name.value = String(got.name).slice(0, 120);
      if (got.serving) serving.value = String(got.serving).slice(0, 60);
      weight.value = got.grams > 0 && got.grams < 5000 ? got.grams : '';
      scanned = true;
      more.open = boxes.slice(4).some(([k]) => k in found);
      out.textContent = `Check these against the photo.${name.value.trim() ? '' : ' Then add a name.'} Blank means it wasn’t on the label or couldn’t be read.`;
      check();
    } catch (e) {
      out.classList.add('bad');
      out.replaceChildren(e.message, button('Try again', () => read(chosen), 'quiet wide'));
    }
  };
  file.onchange = () => { const chosen = file.files[0]; read(chosen); file.value = ''; };
  (back ? subSheet.bind(null, back) : sheet)({ title: 'New food', keep: true }, el('label', { className: 'button wide' }, 'Scan the nutrition label', file), out, picture, doubt,
    field('Name', name), el('div', { className: 'pair' }, field('Serving', serving), field('Serving weight, g', weight)),
    el('p', { className: 'small', textContent: 'Per serving. Leave blank anything you don’t know.' }),
    el('div', { className: 'grid' }, boxes.slice(0, 4).map(([, box, label]) => field(label, box))), more, error,
    button('Save food', async () => {
      const nutrients = values();
      if (!name.value.trim() || nutrients.kcal === undefined) { error.textContent = 'A name and calories are needed.'; return; }
      const label = serving.value.trim() || 'serving';
      const per100 = /^100\s*g$/i.test(label);
      const food = { id: barcodeId || 'mine-' + crypto.randomUUID(), name: name.value.trim(), source: scanned ? 'My food, from its label' : 'My food', nutrients, made: Date.now() };
      await put('foods', per100 ? { ...food, servings: d.servingsPer100g() } : d.withGrams({ ...food, servings: [{ label, factor: 1 }] }, num(weight)));
      await changed();
      const done = state.foods.find((f) => f.id === food.id);
      if (saved) await saved(done); else addFood(done);
    }, ''));
  if (photo) read(photo);
}

// ---- Recipes ----
// An ingredient is { food, unit, qty, line, marinade }, or { name, line, grams, marinade } while no food matches it.
const inGrams = (food, grams) => { const g = d.gramUnit(food); return g >= 0 ? { food, unit: g, qty: grams > 0 ? Math.round(grams * 10) / 10 : servingGrams(food) } : { food, unit: 0, qty: 1 }; };
const blankRecipe = () => ({ id: 'recipe-' + crypto.randomUUID(), name: '', portions: 4, cooked: undefined, items: [], mode: 'drained' });

function importRecipe() {
  const box = el('textarea', { rows: 5, placeholder: 'https://… or the recipe’s text' });
  const out = el('p', { className: 'small' });
  const go = button('Import', async () => {
    const text = box.value.trim();
    if (!text) { out.textContent = 'Paste a link or a recipe first.'; return; }
    go.disabled = true;
    box.blur();
    out.textContent = 'Reading the recipe. This can take up to a minute, so keep the app open…';
    try {
      const link = /^\S+$/.test(text) && /^(https?:\/\/|www\.)/i.test(text) ? text.replace(/^www\./i, 'https://www.') : null;
      const pool = [...state.foods.filter((f) => !d.isRemote(f) && !f.recipe), ...await genericFoods()];
      let got;
      try {
        got = await api('/recipe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(link ? { url: link } : { text }) });
      } catch (e) {
        // Pasted text can be read on the phone, even with no connection.
        const plain = link ? null : splitText(text);
        if (!plain?.lines.length) throw e;
        got = { plain };
      }
      if (!out.isConnected) return;
      const base = { ...blankRecipe(), url: link || undefined, siteKcal: got.siteKcal || undefined, fresh: true };
      if (got.plain) {
        const r = readRecipe(pool, got.plain);
        const items = r.items.map(({ food, name, ...i }) => (food ? { ...inGrams(food, 1), ...(d.gramUnit(food) >= 0 ? { qty: i.grams } : {}), line: i.line, marinade: i.marinade, rough: i.rough } : { name, grams: i.grams, line: i.line, marinade: i.marinade }));
        recipeSheet({ ...base, name: r.title, portions: r.servings, items, meat: r.meat || undefined, usesAll: r.marinadeUsed === 'all', plain: true });
        return;
      }
      const items = (got.ingredients || []).slice(0, 60).map((i) => {
        const names = [i.names || []].flat().map(String).filter(Boolean);
        const food = d.matchIngredient(pool, names);
        const rest = { line: String(i.line || names[0] || ''), marinade: !!i.marinade };
        return food ? { ...inGrams(food, d.isUncooked(food) && i.raw > 0 ? i.raw : i.grams), ...rest } : { name: names.at(-1) || rest.line, grams: i.grams, ...rest };
      });
      const soaked = (got.ingredients || []).filter((i) => i.soaked).reduce((t, i) => t + (Number(i.raw) || 0), 0);
      recipeSheet({ ...base, name: String(got.title || 'Imported recipe'), portions: got.servings > 0 ? Math.round(got.servings) : 4, items, meat: soaked ? Math.round(soaked) : undefined, usesAll: got.marinadeUsed === 'all' });
    } catch (e) { out.textContent = e.message; } finally { go.disabled = false; }
  }, '');
  sheet('Import a recipe', el('label', {}, 'Recipe link or text', box), go, out,
    el('p', { className: 'small', textContent: 'The text goes to Google’s free Gemini to sort the ingredients. If it’s busy, the app reads the recipe itself. Calories always come from the food database.' }));
}

// An unfinished recipe is kept on the phone until it's saved or discarded.
let unfinished = null;
async function keepDraft(r) {
  unfinished = r && r.items.length ? r : null;
  await store.set('recipeDraft', unfinished ? structuredClone(unfinished) : null);
  drawDraft();
}
function drawDraft() {
  const b = $('resume-recipe');
  b.hidden = !unfinished;
  if (unfinished) b.textContent = `Continue “${unfinished.name || 'your recipe'}”`;
}

function recipeSheet(r, at = 0) {
  let place = 0;
  let timer;
  const touch = () => { r.touched = true; clearTimeout(timer); timer = setTimeout(() => keepDraft(r), 300); };
  const again = () => { touch(); recipeSheet(r, $('sheet').scrollTop); };
  const pick = (query, onPick) => { place = $('sheet').scrollTop; pickFood(query, (food) => { onPick(food); touch(); }, { local: true, back: () => recipeSheet(r, place) }); };
  const weightOf = (i) => (i.food ? d.itemGrams(i) : i.grams) || 0;
  const share = () => {
    const total = r.items.filter((i) => i.marinade).reduce((t, i) => t + weightOf(i), 0);
    return { total, keep: d.marinadeKept({ total, meat: r.meat, mode: r.mode, leftover: r.leftover }) };
  };
  const build = () => {
    const { keep } = share();
    return d.recipeFood(r.id, r.name.trim(), r.items.filter((i) => i.food && i.qty > 0).map((i) => (i.marinade ? { ...i, keep } : i)), r.portions > 0 ? r.portions : 1, r.cooked);
  };
  const totals = el('div', { className: 'preview' });
  const kept = el('p', { className: 'small' });
  const draw = () => {
    const n = build().nutrients;
    const { total, keep } = share();
    shown.forEach((update) => update(keep));
    totals.replaceChildren(el('div', { className: 'facts' }, el('span', { className: 'plate' }, plate(n), el('strong', {}, whole(n.kcal), el('small', 'cal'))),
      el('div', {}, MACROS.map(([k, label]) => el('p', { className: k }, el('b', label), ` ${whole(n[k])} g`)))),
    el('span', `Per serving.${r.siteKcal ? ` The recipe’s site says ${whole(r.siteKcal)} cal.` : ''}`));
const part = `${Math.round(total * keep)} of ${Math.round(total)} g (${Math.round(keep * 100)}%)`;
    kept.textContent = r.mode === 'all' ? 'Counting all of the marinade.'
      : r.leftover >= 0 ? `Counting ${part}, from what you weighed.`
        : r.meat > 0 ? `Counting ${part} of the marinade. Meat holds about ${d.UPTAKE * 100}% of its raw weight: ${d.UPTAKE * 100}% of ${Math.round(r.meat)} g is ${Math.round(r.meat * d.UPTAKE)} g. Weigh what’s left over for a better number.`
          : `Counting ${part} of the marinade, a rough guess until you enter the raw meat weight.`;
  };
  const bind = (key, value) => { const box = number(value); box.oninput = () => { r[key] = num(box); touch(); draw(); }; return box; };
  const name = el('input', { value: r.name });
  name.oninput = () => { r.name = name.value; touch(); };

  const shown = [];
  const kcalOf = (i, keep) => (i.food && i.qty > 0 ? (d.entryNutrients(i).kcal ?? 0) * (i.marinade ? keep : 1) : 0);
  const line = (i) => {
    const kcal = el('span', { className: 'kcal-of' });
    shown.push((keep) => {
      const all = kcalOf(i, 1);
      kcal.replaceChildren(i.food && i.qty > 0 ? `${whole(kcalOf(i, keep))} cal` : '–', ...(i.marinade && keep < 0.995 && all >= 1 ? [el('small', `of ${whole(all)}`)] : []));
    });
    const drop = button('×', () => { r.items = r.items.filter((x) => x !== i); again(); }, 'round quiet', `Remove ${i.food?.name || i.name}`);
    const swap = button(i.food ? 'Swap' : 'Find', () => pick(i.food ? i.food.name.split(',')[0] : i.name, (food) => { Object.assign(i, inGrams(food, weightOf(i)), { rough: false }); }), i.food ? 'quiet' : '');
    const soak = button('Marinade', () => { i.marinade = !i.marinade; again(); }, 'quiet');
    soak.setAttribute('aria-pressed', String(!!i.marinade));
    const qty = number(i.food ? i.qty : i.grams);
    qty.setAttribute('aria-label', `Amount of ${i.food?.name || i.name}`);
    qty.oninput = () => { if (i.food) i.qty = num(qty) || 0; else i.grams = num(qty); i.rough = false; touch(); draw(); };
    return el('div', { className: 'ing' }, el('div', { className: 'ing-top' }, el('div', {}, el('span', i.food?.name || i.name), el('span', { className: 'small', textContent: i.food ? `${i.rough ? (i.qty > 0 ? 'Rough weight, please check · ' : 'No weight given, so not counted · ') : ''}${i.line || ''}` : `No match yet, so not counted${i.line ? ` · ${i.line}` : ''}` })), kcal),
      el('div', { className: 'row' }, qty, el('span', { className: 'small', textContent: i.food ? i.food.servings[i.unit].label : 'g' }), soak, swap, drop));
  };
  const heading = (text, items) => { const sum = el('span'); shown.push((keep) => { sum.textContent = `${whole(items.reduce((t, i) => t + kcalOf(i, keep), 0))} cal`; }); return el('h3', { className: 'sums' }, text, sum); };
  const plainOnes = r.items.filter((i) => !i.marinade);
  const soaking = r.items.filter((i) => i.marinade);
  const mode = select([['drained', 'Drained, leftovers thrown out'], ['all', 'Cooked into the dish or served']], r.mode);
  mode.onchange = () => { r.mode = mode.value; again(); };
  const error = el('p', { className: 'small bad' });
  sheet(r.fresh ? 'Check this recipe' : 'Recipe', r.plain ? el('p', { className: 'hint', textContent: 'Google was unavailable, so the app read this one by itself. Check each line, and that the right ones are marked Marinade.' }) : null, field('Name', name), totals,
    el('div', { className: 'pair' }, field('Servings it makes', bind('portions', r.portions)), field('Finished weight, g', bind('cooked', r.cooked))),
    el('p', { className: 'small', textContent: `${r.fresh ? 'The weights are estimates, so check the big ones. ' : ''}Finished weight only matters if you log this in grams. Left blank, it adds up the ingredients, which is usually more than the cooked dish weighs.` }),
    heading('Ingredients', plainOnes), el('p', { className: 'small under', textContent: 'Calories here are for the whole recipe.' }), plainOnes.map(line),
    soaking.length ? [heading('Marinade', soaking), soaking.map(line), field('After marinating, the rest is', mode),
      r.usesAll && r.mode !== 'all' ? el('p', { className: 'hint', textContent: 'This recipe seems to cook or serve the leftover marinade. If you do that, choose “Cooked into the dish”.' }) : null,
      r.mode === 'all' ? null : el('div', { className: 'pair' }, field('Raw meat weight, g', bind('meat', r.meat)), field('Leftover marinade, g', bind('leftover', r.leftover))), kept] : null,
    button('Add an ingredient', () => pick('', (food) => { r.items.push(inGrams(food)); })),
    error, button('Save recipe', async () => {
      if (!r.name.trim() || !(r.portions > 0) || !r.items.some((i) => i.food && i.qty > 0)) { error.textContent = 'It needs a name, servings and at least one ingredient with an amount.'; return; }
      clearTimeout(timer);
      const { fresh, plain, usesAll, touched, ...keepers } = r;
      const old = state.foods.find((f) => f.id === r.id);
      const food = { ...build(), favorite: old?.favorite, recipe: { ...keepers, name: r.name.trim() } };
      await put('foods', food);
      await keepDraft(null);
      await changed();
      addFood(food);
    }, 'wide'), r.fresh || r.touched ? button('Discard changes', async () => { clearTimeout(timer); $('sheet').close(); await keepDraft(null); toast('Recipe discarded.', async () => { recipeSheet(r); touch(); }); }, 'danger wide') : null, r.url ? el('p', { className: 'small' }, el('a', { href: r.url, target: '_blank', rel: 'noreferrer', textContent: 'Open the original recipe' })) : null);
  draw();
  $('sheet').scrollTop = at;
  if (r.fresh && !r.touched) touch();
}

// ---- Metrics ----
function drawMetrics() {
  if ($('view-metrics').hidden) return;
  drawGallery();
  metrics.draw($('metrics'), { state, el, button, seg, today: localDate(), targetFor: targetsFor, logWeight, sources, status: history, checkInCard, openSettings });
}

// Older activity is fetched once, the first time a range needs it.
let digging = false;
async function history(range = metrics.currentRange()) {
  fill(true).catch(() => {});
  const today = localDate();
  const from = shift(today, -range + 1);
  const known = (await store.get('historyFrom')) || shift(today, -1);
  if (digging || !(await connected())) return;
  digging = true;
  try {
    const slept = await store.get('bodyFrom');
    if (slept && from < slept) { await fetchBody(from, shift(slept, -1)); await store.set('bodyFrom', from); await load(); drawMetrics(); }
  } catch { /* tried again next time */ }
  if (from >= known) { digging = false; return; }
  $('metrics-note').textContent = 'Getting older activity from Google Health…';
  try {
    await fetchBurns(from, shift(known, -1));
    await store.set('historyFrom', from);
    $('metrics-note').textContent = '';
    await changed();
  } catch (e) { $('metrics-note').textContent = `Couldn’t get older activity. ${e.message}`; } finally { digging = false; }
}

function logWeight() {
  const today = localDate();
  const on = el('input', { type: 'date', value: today, max: today });
  const lb = number(state.weights.find((w) => w.id === today)?.lb);
  const error = el('p', { className: 'small' });
  const recent = [...state.weights].sort((a, b) => b.id.localeCompare(a.id)).slice(0, 5);
  sheet('Log weight', field('Weight, lb', lb), field('Day', on), error, button('Save', async () => {
    const value = num(lb);
    if (!(value >= 66 && value <= 700) || !on.value || on.value > today) { error.textContent = 'Enter a weight in pounds, for today or earlier.'; return; }
    await store.put('weights', { id: on.value, lb: value });
    $('sheet').close();
    await changed();
  }, ''), ...(recent.length ? [el('h2', 'Recent')] : []), ...recent.map((w) => el('div', { className: 'pair' }, el('span', `${w.id}: ${w.lb} lb`), w.from === 'google' ? el('span', { className: 'small', textContent: 'Google Health' }) : button('Delete', async () => {
    await store.remove('weights', w.id);
    await changed();
    logWeight();
  }, 'quiet', `Delete ${w.id}`))),
  recent.some((w) => w.from === 'google') ? el('p', { className: 'small', textContent: 'To fix one from Google Health, change it there, or log that day here to use your number instead.' }) : null);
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
  // With a recent weigh-in, that is your weight. Typing another here would only be undone.
  const scale = d.recentWeight(state.weights, localDate());
  const weight = number(scale ?? p.weightLb);
  weight.disabled = scale !== null;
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
      if (state.targets?.shift) chosen.shift = state.targets.shift;
      await savePlan(suggested?.profile || state.profile, chosen);
      await changed();
      await drawProfile();
      toast('Targets saved.');
    }, ''));
  };
  if (state.targets) showEdit(state.targets);
  else edit.replaceChildren(el('p', { className: 'small', textContent: 'Fill in “About you” for a suggestion.' }));
  const about = el('details', { open: !state.targets || !state.profile }, el('summary', 'About you'), field('Sex (used by the estimate)', sex), field('Age', age), el('div', { className: 'pair' }, field('Height, ft', feet), field('in', inches)),
    el('div', { className: 'pair' }, field('Weight, lb', weight), field('Goal weight, lb', goal)), scale === null ? '' : el('p', { className: 'small', textContent: 'Your weight comes from your weigh-ins. To change it, log one in Metrics.' }), field('Weight change', rate), field('Baseline activity', activity), p.burnFix ? el('div', { className: 'pair' }, el('span', { className: 'small', textContent: `Weekly check-ins corrected your burn by ${p.burnFix < 0 ? '−' : '+'}${Math.abs(p.burnFix)} cal a day.` }), button('Reset', clearFix, 'quiet slim')) : '',
    el('label', { className: 'check' }, add, el('span', 'Add calories burned above baseline to my target')),
    el('p', { className: 'small', textContent: 'Trackers often overestimate calories burned. If your weight stalls, turn this off.' }),
    button('Work out my target', () => {
      const profile = { sex: sex.value, age: num(age), heightIn: (num(feet) || 0) * 12 + (num(inches) || 0), weightLb: num(weight), goalLb: num(goal), rateLb: Number(rate.value), activity: Number(activity.value), addBurned: add.checked, ...(p.burnFix ? { burnFix: p.burnFix } : {}) };
      const r = d.plan(profile);
      if (r.error) { out.textContent = r.error; return; }
      suggested = { kcal: r.targets.kcal, profile };
      const done = r.weeks ? new Date(Date.now() + r.weeks * 7 * 86400000).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : null;
      out.replaceChildren(row('Resting (BMR)', whole(r.bmr)), row('Baseline activity', `+${whole(r.baseline)}`), profile.burnFix ? row('Correction from your weigh-ins', `${profile.burnFix < 0 ? '−' : '+'}${whole(Math.abs(profile.burnFix))}`) : '', r.change ? row(r.change < 0 ? 'Deficit' : 'Surplus', `${r.change < 0 ? '−' : '+'}${whole(Math.abs(r.change))}`) : '', row('Daily target', whole(r.targets.kcal)),
        el('p', { className: 'small', textContent: [done && `At this pace you’d reach ${profile.goalLb} lb around ${done}.`, r.slowed && 'I limited the pace to 1% of your weight a week.', r.floored && 'Held at the minimum safe level, so it will be slower than you picked.', 'These are estimates. Change anything below, then tap Use these targets.'].filter(Boolean).join(' ') }));
      showEdit(r.targets);
    }, ''));
  $('profile').replaceChildren(about, out, el('details', { open: true }, el('summary', 'Daily targets'), edit));
  drawShift();
  drawStatus();
}
// Back to the plain estimate.
async function clearFix() {
  const { burnFix, ...profile } = state.profile;
  const next = d.plan(profile);
  await savePlan(profile, state.targets?.auto && !next.error ? d.replan(state.targets, state.profile, next.targets) : state.targets);
  await changed();
  await drawProfile();
  toast('Correction removed.');
}

// More on some days of the week, less on the others, for the same total.
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function drawShift() {
  const box = $('day-shift');
  const { targets, profile } = state;
  if (!targets?.kcal) { box.replaceChildren(say('Set your targets first.')); return; }
  const floor = d.calorieFloor(profile?.sex || 'male');
  let days = [...(targets.shift?.days || [])];
  const extra = select([100, 150, 200, 250, 300, 400, 500, 600].map((n) => [n, `${n} calories more`]), targets.shift?.extra || 300);
  const out = el('p', { className: 'small' });
  const draw = () => {
    const shift = { days, extra: Number(extra.value) };
    const at = (on) => targets.kcal + d.shiftFor(shift, targets.kcal, floor, WEEKDAYS.findIndex((_, i) => days.includes(i) === on));
    const most = days.length && days.length < 7 && d.shiftFor(shift, targets.kcal, floor, days[0]) < shift.extra;
    out.textContent = !days.length ? 'Pick the days you want to eat more. The other days drop a little, so the week adds up the same.'
      : days.length > 6 ? 'Leave at least one day unpicked.'
        : `${WEEKDAYS.filter((_, i) => days.includes(i)).join(', ')}: ${whole(at(true))} cal. Other days: ${whole(at(false))}.${most ? ` That’s the most it can move without going under ${whole(floor)} on the others.` : ''} Protein stays the same, and activity still adds on top.`;
  };
  const chips = WEEKDAYS.map((name, i) => { const b = button(name, () => { days = days.includes(i) ? days.filter((x) => x !== i) : [...days, i].sort(); b.setAttribute('aria-pressed', String(days.includes(i))); draw(); }, 'chip'); b.setAttribute('aria-pressed', String(days.includes(i))); return b; });
  extra.onchange = draw;
  draw();
  const keep = async (shift) => {
    const { shift: old, ...rest } = state.targets;
    await savePlan(state.profile, shift ? { ...rest, shift } : rest);
    await changed();
    drawShift();
    toast(shift ? 'Higher days saved.' : 'Every day has the same target again.');
  };
  box.replaceChildren(el('div', { className: 'week' }, chips), field('On those days', extra), out,
    el('div', { className: 'row' }, button('Save', () => { if (days.length && days.length < 7) keep({ days, extra: Number(extra.value) }); }, ''), targets.shift ? button('Turn off', () => keep(null)) : null));
}

// What each Settings group is set to, readable without opening it.
async function drawStatus() {
  if ($('view-more').hidden) return;
  const { targets, profile } = state;
  const when = (at) => new Date(at).toLocaleString(undefined, localDate(new Date(at)) === localDate() ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric' });
  const [lock, backed, synced, url, code] = await Promise.all(['backupKey', 'backupAt', 'syncAt', 'url', 'code'].map(store.get));
  $('sum-targets').textContent = targets?.kcal ? `${whole(targets.kcal)} cal${profile?.rateLb ? `, ${profile.goalLb < profile.weightLb ? 'lose' : 'gain'} ${profile.rateLb} lb a week` : ''}` : 'Not set';
  $('sum-days').textContent = targets?.shift ? `${targets.shift.days.map((i) => WEEKDAYS[i]).join(', ')}` : 'Off';
  $('sum-backup').textContent = !lock ? 'Off' : backed ? when(backed) : 'Not yet';
  $('sum-health').textContent = synced ? `Synced ${when(synced)}` : 'Not connected';
  $('sum-helper').textContent = url && code ? 'Set up' : 'Not set up';
}

// ---- Backup ----
const payload = async () => {
  const data = {};
  for (const n of store.DATA_STORES) data[n] = await store.all(n);
  // The helper address and access code are deliberately left out.
  return { made: new Date().toISOString(), data, settings: { profile: await store.get('profile') || null, targets: await store.get('targets') || null, plans: await store.get('plans') || [], chains: await store.get('chains') || null, lessons: await store.get('lessons') || null, gone: await store.get('gone') || null, checkinAt: await store.get('checkinAt') || null } };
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
  drawStatus();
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
  // Older backups have no plan history. An empty one keeps this phone's from being mixed in.
  const settings = Object.fromEntries(Object.entries({ plans: [], ...found.settings }).filter(([k, v]) => ['profile', 'targets', 'plans', 'chains', 'lessons', 'gone', 'checkinAt'].includes(k) && v));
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

// ---- What the app has learned from your corrections ----
function drawLessons() {
  const count = state.lessons.length;
  $('lessons').replaceChildren(...(count ? [el('span', { className: 'small', textContent: `Learned from your corrections: ${count} food${count === 1 ? '' : 's'}` }), button('Show', () => showLessons(), 'quiet', 'Show what was learned from your corrections')] : []));
}
async function forget(lessons) {
  await store.set('lessons', lessons);
  await store.set('dirty', Date.now());
  await load();
  drawLessons();
}
// Every correction in plain words, each with its own way out.
async function showLessons(refresh = true) {
  const list = el('div');
  const foodOf = async (l) => (d.isRemote({ id: l.foodId }) ? details.get(l.foodId) : await localFood(l.foodId));
  const line = async (l) => {
    const food = await foodOf(l);
    const label = l.label || l.pick?.typed || food?.name || l.name;
    const title = label[0].toUpperCase() + label.slice(1);
    const by = d.portionFactor([l], l.kind, l.name, l.foodId);
    const facts = [
      l.pick ? `Uses ${food ? `“${food.name}”` : 'the food you swapped in'}` : '',
      l.last ? `Last time: guessed ${l.last[0]} g, you set ${l.last[1]} g` : '',
      l.logs.length ? (by === 1 ? 'Weight guesses stay as they are' : `Weight guesses go ${by > 1 ? 'up' : 'down'} about ${Math.round(Math.abs(by - 1) * 100)}%`) : '',
      l.amount ? `Starts at ${food ? d.amountText({ food, unit: 0, qty: l.amount }) : `${l.amount} serving${l.amount === 1 ? '' : 's'}`}` : '',
    ].filter(Boolean);
    return el('div', { className: 'pair lesson' }, el('div', {}, el('span', title), l.kind === 'said' ? el('span', { className: 'small', textContent: 'From Describe' }) : null, facts.map((t) => el('span', { className: 'small', textContent: t }))),
      button('×', async () => {
        if (!confirm(`Forget what was learned about ${title}?`)) return;
        await forget(state.lessons.filter((x) => !(x.kind === l.kind && x.name === l.name)));
        if (state.lessons.length) showLessons(false); else $('sheet').close();
      }, 'round quiet', `Forget ${title}`));
  };
  const remote = state.lessons.filter((l) => d.isRemote({ id: l.foodId })).map((l) => ({ id: l.foodId, typed: l.pick?.typed }));
  const fillIn = async () => list.replaceChildren(...await Promise.all(state.lessons.map(line)));
  await fillIn();
  sheet('Your corrections', el('p', { className: 'small', textContent: 'What the app changes in its next guess for each food. Weights move partway toward yours at first, and closer each time you correct them.' }), list, remote.length ? credit() : null,
    button('Forget all', async () => {
      if (!confirm('Forget everything learned from your corrections? Your diary stays as it is.')) return;
      await forget([]);
      $('sheet').close();
    }, 'danger wide'));
  // Restaurant names aren't kept on the phone, so fill them in once they arrive.
  if (refresh && stale(remote).length) { try { await fetchDetails(stale(remote)); if (list.isConnected) await fillIn(); } catch { /* shown without their names */ } }
}

// ---- Screens ----
let mineOpen = false;
const tools = () => document.querySelectorAll('#view-add [data-tool]');
// The first time, the photo panel explains where photos go. After that the camera button opens the camera.
let photoSeen = false;
export function openTool(name) {
  for (const b of tools()) {
    const on = b.dataset.tool === name;
    b.setAttribute('aria-expanded', String(on));
    const box = $('tool-' + b.dataset.tool);
    if (box) box.hidden = !on;
  }
  // My own opens on your foods, and leaves the list as it was before.
  const mine = name === 'new';
  pruning = false;
  if (mine !== mineOpen) { tab = mine ? 'mine' : tab === 'mine' ? 'usual' : tab; mineOpen = mine; if (!dining && name !== 'restaurant') drawFinder(); $('tabs').scrollLeft = mine ? $('tabs').scrollWidth : 0; }
  const was = dining;
  dining = name === 'restaurant';
  if (name === 'describe') $('describe-text').focus();
  if (name === 'photo') { drawLessons(); if (photoSeen) $('meal').click(); else { photoSeen = true; store.set('photoSeen', true); } }
  if (dining || was) { chain = near = null; onlyFits = false; drawChains(); drawFinder(); }
}

let lastTab = 'today';
export function openSettings(group) {
  showTab('more');
  if (group) $('set-' + group).open = true;
}
export function showTab(name) {
  if (name !== 'more') lastTab = name;
  for (const view of ['today', 'metrics', 'add', 'more']) {
    $('view-' + view).hidden = view !== name;
    if (view !== 'more') $('nav-' + view).setAttribute('aria-current', view === name ? 'page' : 'false');
  }
  drawTray();
  if (name === 'today') keepPage();
  if (name === 'more') { drawPhotoCount(); drawStatus(); }
  if (name === 'add') { openTool(null); drawFinder(); }
  scrollTo(0, 0);
  if (name === 'metrics') { drawMetrics(); history(); }
}

export async function start(callHelper) {
  api = callHelper;
  await loadDetails();
  await load();
  tidyPhotos().catch(() => {});
  for (const view of ['today', 'metrics', 'add', 'more']) $('nav-' + view).onclick = () => { if (view === 'add') meal = mealNow();
    // Tapping Today while already there goes back to today's date.
    if (view === 'today' && !$('view-today').hidden && date !== localDate()) { date = localDate(); drawDay(); }
    showTab(view);
  };
  $('metrics-more').onclick = () => showTab('more');
  $('more-done').onclick = () => showTab(lastTab);
  $('date').onchange = (e) => { if (e.target.value) { date = e.target.value; drawDay(); } };
  const go = (by) => { date = shift(date, by); drawDay(); };
  $('prev').onclick = () => go(-1);
  $('next').onclick = () => go(1);
  swipeDays($('day-bar'), go);
  swipeRows($('meals'), (id) => { const e = state.entries.find((x) => x.id === id); if (e) deleteEntry(e); });
  pullToClose($('sheet'), dismiss);
  // A tap on the dimmed page behind a sheet closes it.
  $('sheet').addEventListener('click', (e) => { if (e.target === $('sheet') && e.clientY < $('sheet').getBoundingClientRect().top) dismiss(); });
  keyboardRoom();
  new IntersectionObserver(([x]) => $('day-bar').classList.toggle('past', !x.isIntersecting && !$('view-today').hidden)).observe($('summary'));
  photoSeen = !!(await store.get('photoSeen'));
  $('copy-day').onclick = () => copyFrom(null);
  $('water-8').onclick = () => addWater(8);
  $('water-16').onclick = () => addWater(16);
  $('water-undo').onclick = undoWater;
  $('meal-pick').replaceChildren(...d.MEALS.map((m) => button(m, () => { meal = m; if (near) drawChains(); drawFinder(); drawTray(); }, '')));
  for (const b of tools()) if (b.dataset.tool !== 'barcode') b.onclick = () => openTool(b.getAttribute('aria-expanded') === 'true' ? null : b.dataset.tool);
  watchFinger();
  // The keyboard's return key puts the keyboard away. Its label says so.
  const typing = (node) => node.matches?.('input:not([type=checkbox], [type=date], [type=file])');
  addEventListener('focusin', (e) => { if (typing(e.target)) e.target.enterKeyHint = e.target.type === 'search' ? 'search' : 'done'; });
  addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && typing(e.target)) { e.preventDefault(); e.target.blur(); } });
  $('find').oninput = async () => {
    await still();
    // Nothing new was typed, so leave the list alone.
    if ($('find').value.trim() && $('find').value.trim() === drawnQuery) return;
    drawFinder();
  };
  for (const b of $('tabs').children) b.onclick = () => { tab = b.dataset.tab; pruning = false; $('find').value = ''; drawFinder(); };
  $('describe-go').onclick = async () => { const box = $('describe-text'); if (await runDescribe(box.value.trim(), $('out-describe'), [$('describe-go')])) box.value = ''; };
  $('quick-add').onclick = () => quickAdd();
  $('tray-open').onclick = openTray;
  $('tray-log').onclick = () => logTray();
  $('new-food').onclick = () => newFood();
  $('new-recipe').onclick = () => recipeSheet(blankRecipe());
  $('import-recipe').onclick = importRecipe;
  $('resume-recipe').onclick = () => recipeSheet(unfinished);
  unfinished = (await store.get('recipeDraft')) || null;
  drawDraft();
  wireBackup();
  drawDay();
  drawTray();
  addEventListener('error', (e) => { if (e.message) toast(`Something went wrong: ${e.message}`); });
  addEventListener('unhandledrejection', (e) => toast(`Something went wrong: ${e.reason?.message || e.reason}`));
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
