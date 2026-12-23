// The Metrics tab: trends drawn from the diary, weigh-ins and synced activity.
import * as d from './diary.js';

const NS = 'http://www.w3.org/2000/svg';
const W = 330;
const H = 150;
const PAD = { left: 46, right: 8, top: 12, bottom: 20 };
const svg = (tag, attrs, ...kids) => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...kids);
  return node;
};
const whole = (n) => Math.round(n).toLocaleString();
const words = (day, options) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, options);
const longDay = (day) => words(day, { weekday: 'short', month: 'short', day: 'numeric' });

// Draws columns or a weight line. points: [{ day, value, note }], value null for a gap.
function chart({ points, ref, line, low, unit = '', label, color, onPick }) {
  const known = points.flatMap((p) => [p.value, p.trend]).filter((v) => v != null);
  if (ref) known.push(ref.value);
  const { min, max, ticks } = d.axis(known, !!line, low);
  const x0 = PAD.left;
  const wide = W - PAD.left - PAD.right;
  const slot = wide / points.length;
  const y = (v) => PAD.top + (1 - (v - min) / (max - min || 1)) * (H - PAD.top - PAD.bottom);
  const mid = (i) => x0 + slot * (i + 0.5);
  const node = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': label });
  for (const t of ticks) {
    node.append(svg('line', { class: t === 0 && min < 0 ? 'zero' : 'grid', x1: x0, x2: W - PAD.right, y1: y(t), y2: y(t) }), svg('text', { x: x0 - 6, y: y(t) + 4, 'text-anchor': 'end' }, max >= 10000 && t ? `${t / 1000}K` : t.toLocaleString().replace('-', '−')));
  }
  const thick = Math.min(24, Math.max(2, slot - 2));
  const marks = points.map((p, i) => {
    if (p.value == null) return null;
    if (line) return svg('circle', { class: 'dot-raw', cx: mid(i), cy: y(p.value), r: 3 });
    // Rounded at the data end, square on the baseline.
    const top = y(Math.max(p.value, 0));
    const tall = Math.max(1, Math.abs(y(p.value) - y(0)));
    const r = Math.min(4, thick / 2, tall);
    const left = mid(i) - thick / 2;
    const up = p.value >= 0;
    const path = up
      ? `M${left},${top + tall}V${top + r}q0,${-r} ${r},${-r}h${thick - 2 * r}q${r},0 ${r},${r}V${top + tall}Z`
      : `M${left},${top}V${top + tall - r}q0,${r} ${r},${r}h${thick - 2 * r}q${r},0 ${r},${-r}V${top}Z`;
    return svg('path', { d: path, class: `mark ${typeof color === 'function' ? color(p.value) : color}` });
  });
  node.append(...marks.filter(Boolean));
  if (ref) node.append(svg('line', { class: 'ref', x1: x0, x2: W - PAD.right, y1: y(ref.value), y2: y(ref.value) }));
  if (line) {
    const path = points.map((p, i) => (p.trend == null ? null : `${mid(i)},${y(p.trend)}`)).filter(Boolean);
    node.append(svg('polyline', { class: 'trend', points: path.join(' ') }));
  }
  const every = Math.ceil(points.length / 5);
  points.forEach((p, i) => { if (i % every === 0) node.append(svg('text', { x: mid(i), y: H - 4, 'text-anchor': 'middle' }, points.length <= 7 ? words(p.day, { weekday: 'short' }) : words(p.day, { month: 'numeric', day: 'numeric' }))); });
  const cursor = svg('line', { class: 'cursor', y1: PAD.top, y2: H - PAD.bottom, visibility: 'hidden' });
  node.prepend(cursor);
  const pick = (e) => {
    const box = node.getBoundingClientRect();
    const i = Math.min(points.length - 1, Math.max(0, Math.floor((((e.clientX - box.left) / box.width) * W - x0) / slot)));
    cursor.setAttribute('x1', mid(i));
    cursor.setAttribute('x2', mid(i));
    cursor.setAttribute('visibility', 'visible');
    onPick(points[i], unit);
  };
  node.addEventListener('pointerdown', pick);
  node.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || e.pressure > 0) pick(e); });
  return node;
}

let range = 30;
let nutrient = 'protein';

export function draw(root, { state, el, button, today, targetFor, logWeight, updateTargets, sources, status }) {
  const weekly = range > 31;
  const days = d.dayList(today, range);
  const table = d.dayTable(state, days, targetFor);
  const show = (rows, get, note) => d.bucket(rows, get, weekly).map((p) => ({ ...p, note: note?.(p) }));

  // One card: a headline number, the chart, a line that reads out the tapped day, and a table.
  const card = ({ title, big, small, points, empty, extra = [], top = [], ...options }) => {
    const section = el('section', { className: 'metric' }, el('h2', {}, title, ...top));
    if (!points.some((p) => p.value != null || p.trend != null)) { section.append(el('p', { className: 'small', textContent: empty }), ...extra); return section; }
    const rest = 'Tap the chart to read a day.';
    const out = el('p', { className: 'small read', textContent: rest });
    const name = (p) => (weekly && !options.line ? `Week of ${words(p.day, { month: 'short', day: 'numeric' })}` : longDay(p.day));
    const say = (p, unit) => `${name(p)}: ${p.value == null && p.trend == null ? 'nothing recorded' : [p.value == null ? '' : `${p.partial ? 'at least ' : ''}${options.line ? d.round(p.value) : whole(p.value)} ${unit}`, p.trend == null ? '' : `trend ${d.round(p.trend)} ${unit}`].filter(Boolean).join(', ')}${weekly && !options.line && p.value != null ? ' a day' : ''}`;
    const rows = points.filter((p) => p.value != null);
    section.append(el('p', { className: 'headline' }, el('strong', big), el('span', small)),
      chart({ points, label: `${title}. ${big} ${small}`, ...options, onPick: (p, unit) => { out.textContent = say(p, unit); } }),
      ...(options.ref ? [el('p', { className: 'small key' }, el('i', { className: 'dash' }), `${options.ref.name} ${options.line ? d.round(options.ref.value) : whole(options.ref.value)}`)] : []), out,
      el('details', {}, el('summary', 'Table'), el('table', {}, rows.map((p) => el('tr', {}, el('td', name(p)), el('td', say(p, options.unit || '').replace(/^.*?: /, '')))).reverse())), ...extra);
    return section;
  };

  const past = table.filter((r) => r.day !== today);
  const logged = past.filter((r) => r.logged);
  const mean = (rows, get) => { const v = rows.map(get).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const eaten = mean(logged, (r) => r.sum.kcal ?? null);
  const goal = mean(logged.length ? logged : table, (r) => r.target?.kcal ?? null);
  const balance = (r) => (r.logged && r.burned != null && r.day !== today && !r.partial.has('kcal') ? (r.sum.kcal || 0) - r.burned : null);
  const gap = mean(table, balance);
  // Without a profile there is no resting burn to add, so only the active part is shown.
  const spent = (r) => (state.profile ? r.burned : r.active);
  const burned = mean(past, spent);
  const active = mean(past, (r) => r.active);

  const eatenHere = state.entries.filter((e) => e.date >= days[0] && e.date <= today);
  const where = (key) => button('Which foods?', () => sources(key, eatenHere, `in ${range} days`));

  // Weight
  const trend = d.weightTrend(state.weights);
  const at = new Map(trend.map((t) => [t.day, t]));
  const latest = trend.at(-1);
  const inRange = trend.filter((t) => t.day >= days[0]);
  const moved = inRange.length > 1 ? inRange.at(-1).trend - inRange[0].trend : null;
  const drift = latest && state.profile && Math.abs(latest.trend - state.profile.weightLb) >= 2;
  const weight = card({
    title: 'Weight', line: true, unit: 'lb', color: 'goal', top: [button('Log weight', logWeight)],
    big: latest ? `${d.round(latest.trend)} lb` : '', small: moved === null ? 'smoothed trend' : `${moved > 0 ? '+' : moved < 0 ? '−' : ''}${d.round(Math.abs(moved))} lb in ${range} days`,
    points: days.map((day) => ({ day, value: at.get(day)?.lb ?? null, trend: at.get(day)?.trend ?? null })),
    ref: state.profile?.goalLb && latest ? { name: 'Goal', value: state.profile.goalLb } : null,
    empty: latest ? 'No weigh-ins in this range.' : 'Weigh-ins from Google Health show up here, or log one yourself. A few times a week is enough. The trend line smooths out daily swings from water and salt.',
    extra: drift ? [el('div', { className: 'pair' }, el('p', { className: 'small', textContent: `Your targets still use ${d.round(state.profile.weightLb)} lb.` }), button('Update', () => updateTargets(d.round(latest.trend))))] : [],
  });

  const [, title, unit] = d.NUTRIENTS.find(([k]) => k === nutrient);
  const choose = el('select', { onchange: () => { nutrient = choose.value; redraw(); } }, d.NUTRIENTS.filter(([k]) => k !== 'kcal').map(([k, text]) => el('option', { value: k, textContent: text })));
  choose.value = nutrient;
  choose.setAttribute('aria-label', 'Nutrient');
  const amount = (r) => (nutrient === 'water' ? r.sum.water ?? null : r.logged ? r.sum[nutrient] ?? null : null);
  const unsure = (p) => p.rows.some((r) => r.partial.has(nutrient));
  const average = mean(past, amount);
  const aim = mean(logged.length ? logged : table, (r) => r.target?.[nutrient] ?? null);

  const redraw = () => draw(root, { state, el, button, today, targetFor, logWeight, updateTargets, sources, status });
  const ranges = el('div', { className: 'chips' }, [7, 30, 90].map((n) => {
    const b = button(`${n} days`, () => { range = n; redraw(); status(n); }, 'chip');
    b.setAttribute('aria-pressed', String(n === range));
    return b;
  }));
  const open = window.scrollY;
  root.replaceChildren(ranges, weight,
    card({
      title: 'Calories eaten', extra: eatenHere.length ? [where('kcal')] : [], unit: 'cal', color: 'kcal', big: eaten === null ? '—' : `${whole(eaten)} a day`, small: `${logged.length} of ${past.length} days logged`,
      points: show(table, (r) => (r.logged ? r.sum.kcal ?? null : null)).map((p) => ({ ...p, partial: p.rows.some((r) => r.partial.has('kcal')) })),
      ref: goal ? { name: 'Average target', value: goal } : null, empty: 'Nothing logged in this range yet.',
    }),
    card({
      title: state.profile ? 'Calories burned' : 'Active calories burned', unit: 'cal', color: 'burned', big: burned === null ? '—' : `${whole(burned)} a day`,
      small: state.profile && active !== null ? `${whole(active)} of it from activity` : 'from Google Health',
      points: show(table, spent), empty: 'No activity synced for this range yet.',
    }),
    card({
      title: 'Eaten minus burned', unit: 'cal', color: (v) => (v > 0 ? 'orange' : 'blue'),
      big: gap === null ? '—' : `${whole(Math.abs(gap))} ${gap <= 0 ? 'under' : 'over'} a day`, small: gap === null ? '' : `about ${d.round(Math.abs(gap) / 500)} lb a week ${gap <= 0 ? 'lost' : 'gained'} if the tracker is right`,
      points: show(table, balance), empty: state.profile ? 'This needs a finished day with both food and Google Health activity.' : 'Finish About you in Settings to see this.',
    }),
    card({
      title: 'Nutrients', top: [choose], extra: eatenHere.length ? [where(nutrient)] : [], unit, color: d.tone(nutrient), big: average === null ? '—' : `${whole(average)} ${unit} a day`, small: title,
      points: show(table, amount).map((p) => ({ ...p, partial: unsure(p) })), ref: aim ? { name: nutrient === 'sodium' ? 'Limit' : 'Target', value: aim } : null, empty: `No ${title.toLowerCase()} recorded in this range.`,
    }),
    el('p', { className: 'small', textContent: `Averages leave out today, since it isn’t finished.${weekly ? ' At 90 days, each column is one week’s daily average.' : ''}` }));
  window.scrollTo(0, open);
}
export const currentRange = () => range;
