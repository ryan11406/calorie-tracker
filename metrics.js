// The Metrics tab: trends drawn from the diary, weigh-ins and synced activity.
import * as d from './diary.js';
import * as insights from './insights.js';

const NS = 'http://www.w3.org/2000/svg';
const W = 345;
const PAD = { left: 46, right: 4, top: 10, bottom: 20 };
const svg = (tag, attrs, ...kids) => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...kids);
  return node;
};
const whole = (n) => Math.round(n).toLocaleString();
const words = (day, options) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, options);
const longDay = (day) => words(day, { weekday: 'short', month: 'short', day: 'numeric' });
const tens = (n) => whole(Math.round(n / 10) * 10);
const signed = (n, text = whole) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${text(Math.abs(n))}`;
const clock = (hours) => { const m = Math.round(hours * 60); return `${Math.floor(m / 60)} h ${m % 60} m`; };

// Draws columns or a line. points: [{ day, value, trend }], value null for a gap.
function chart({ points, ref, line, low, tall = 140, label, color, tick, names, onPick }) {
  const H = tall;
  const known = points.flatMap((p) => [p.value, p.trend]).filter((v) => v != null);
  if (ref && !ref.hidden) known.push(ref.value);
  const { min, max, ticks } = d.axis(known, !!line, low);
  const x0 = PAD.left;
  const slot = (W - PAD.left - PAD.right) / points.length;
  const y = (v) => PAD.top + (1 - (v - min) / (max - min || 1)) * (H - PAD.top - PAD.bottom);
  const mid = (i) => x0 + slot * (i + 0.5);
  const node = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': label });
  for (const t of ticks) {
    node.append(svg('line', { class: t === 0 && min < 0 ? 'zero' : 'grid', x1: x0, x2: W - PAD.right, y1: y(t), y2: y(t) }), svg('text', { x: x0 - 6, y: y(t) + 4, 'text-anchor': 'end' }, tick ? tick(t) : max >= 10000 && t ? `${t / 1000}K` : t.toLocaleString().replace('-', '−')));
  }
  const thick = Math.min(24, Math.max(2, slot - 2));
  node.append(...points.map((p, i) => {
    if (p.value == null) return null;
    if (line) return svg('circle', { class: 'dot-raw', cx: mid(i), cy: y(p.value), r: points.length > 40 ? 2 : 2.5 });
    // Rounded at the data end, square on the baseline.
    const top = y(Math.max(p.value, 0));
    const tallness = Math.max(1, Math.abs(y(p.value) - y(0)));
    const r = Math.min(4, thick / 2, tallness);
    const left = mid(i) - thick / 2;
    const path = p.value >= 0
      ? `M${left},${top + tallness}V${top + r}q0,${-r} ${r},${-r}h${thick - 2 * r}q${r},0 ${r},${r}V${top + tallness}Z`
      : `M${left},${top}V${top + tallness - r}q0,${r} ${r},${r}h${thick - 2 * r}q${r},0 ${r},${-r}V${top}Z`;
    return svg('path', { d: path, class: `mark ${typeof color === 'function' ? color(p.value) : color}` });
  }).filter(Boolean));
  if (ref && !ref.hidden) node.append(svg('line', { class: 'ref', x1: x0, x2: W - PAD.right, y1: y(ref.value), y2: y(ref.value) }));
  if (line) node.append(svg('polyline', { class: `trend ${color}`, points: points.map((p, i) => (p.trend == null ? null : `${mid(i)},${y(p.trend)}`)).filter(Boolean).join(' ') }));
  const every = Math.ceil(points.length / 7) === 1 ? 1 : Math.ceil(points.length / 5);
  points.forEach((p, i) => { if (i % every === 0) node.append(svg('text', { x: mid(i), y: H - 4, 'text-anchor': 'middle' }, names ? names[i] : points.length <= 7 ? words(p.day, { weekday: 'short' }) : words(p.day, { month: 'numeric', day: 'numeric' }))); });
  const cursor = svg('line', { class: 'cursor', y1: PAD.top, y2: H - PAD.bottom, visibility: 'hidden' });
  node.prepend(cursor);
  if (!onPick) return node;
  const pick = (e) => {
    const box = node.getBoundingClientRect();
    const i = Math.min(points.length - 1, Math.max(0, Math.floor((((e.clientX - box.left) / box.width) * W - x0) / slot)));
    cursor.setAttribute('x1', mid(i));
    cursor.setAttribute('x2', mid(i));
    cursor.setAttribute('visibility', 'visible');
    onPick(points[i]);
  };
  const clear = () => { cursor.setAttribute('visibility', 'hidden'); onPick(null); };
  node.addEventListener('pointerdown', pick);
  node.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || e.pressure > 0) pick(e); });
  node.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') clear(); });
  return node;
}

let range = 30;
let nutrient = 'protein';
let energy = 'eaten';
let health = 'steps';
export const currentRange = () => range;

export function draw(root, tools) {
  const { state, el, button, seg, today, targetFor, logWeight, sources, status, checkInCard, openSettings } = tools;
  const redraw = () => draw(root, tools);
  const weekly = range > 31;
  const days = d.dayList(today, range);
  const table = d.dayTable(state, days, targetFor);
  const show = (rows, get) => d.bucket(rows, get, weekly);
  const small = (textContent) => el('p', { className: 'small', textContent });

  // One card: a headline that turns into the reading of the day you touch, the chart, and a table.
  const card = ({ title, big, small: under, points, empty, extra = [], top = [], pick: chooser, text = whole, ...options }) => {
    const section = el('section', { className: 'metric' }, el('h2', {}, title, ...top), ...(chooser ? [chooser] : []));
    if (!points.some((p) => p.value != null || p.trend != null)) { section.append(small(empty), ...extra); return section; }
    const name = (p) => (weekly && !options.line ? `Week of ${words(p.day, { month: 'short', day: 'numeric' })}` : longDay(p.day));
    const unit = options.unit ? ` ${options.unit}` : '';
    const value = (p) => (p.value == null ? (p.trend == null ? 'Nothing' : `${text(p.trend)}${unit}`) : `${p.partial ? '≥' : ''}${text(p.value)}${unit}`);
    const aside = (p) => `${name(p)}${p.trend != null && p.value != null ? `, trend ${text(p.trend)}` : ''}${weekly && !options.line && p.value != null ? ', a day' : ''}`;
    const strong = el('strong', big);
    const span = el('span', under);
    const head = el('p', { className: 'headline' }, strong, span);
    head.setAttribute('aria-live', 'polite');
    const rows = points.filter((p) => p.value != null);
    const key = options.ref ? el('span', { className: 'key' }, options.ref.hidden ? null : el('i', { className: 'dash' }), `${options.ref.name} ${text(options.ref.value)}${options.ref.note || ''}`) : el('span');
    section.append(head,
      chart({ points, label: `${title}. ${big} ${under}`, ...options, onPick: (p) => { strong.textContent = p ? value(p) : big; span.textContent = p ? aside(p) : under; } }),
      el('details', { className: 'as-table' }, el('summary', {}, key, el('span', 'Table')), el('table', {}, rows.map((p) => el('tr', {}, el('td', name(p)), el('td', value(p)))).reverse())), ...extra);
    return section;
  };

  const past = table.filter((r) => r.day !== today);
  const logged = past.filter((r) => r.logged);
  const mean = (rows, get) => { const v = rows.map(get).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const eatenHere = state.entries.filter((e) => e.date >= days[0] && e.date <= today);
  const where = (key) => button('Which foods?', () => sources(key, eatenHere, `in ${range} days`), 'quiet slim');

  // ---- The last seven finished days
  const { now, before } = insights.weekSummary(state, today, targetFor);
  const [change] = insights.weightChanges(state.weights, today, [7]);
  const against = (a, b, text, none = '') => (a == null || b == null ? none : `${signed(a - b, text)} from the week before`);
  const tile = (label, value, unit, note, tone) => el('div', { className: `tile ${tone}` }, el('span', label), el('strong', {}, value, unit ? el('small', ` ${unit}`) : null), el('span', { className: 'small', textContent: note }));
  const week = now.logged || now.steps != null || change.lb != null ? el('section', { className: 'metric' }, el('h2', 'Last 7 days'), el('div', { className: 'tiles' },
    tile('Eaten', now.kcal == null ? '–' : whole(now.kcal), 'a day', now.kcal == null ? 'Nothing logged' : now.target ? `${whole(Math.abs(now.kcal - now.target))} ${now.kcal > now.target ? 'over' : 'under'} target` : `${now.logged} days logged`, 'kcal'),
    tile('Protein', now.protein == null ? '–' : whole(now.protein), 'g a day', now.proteinDays == null ? '' : `Reached on ${now.proteinDays} of ${now.logged} days`, 'protein'),
    tile('Weight trend', change.lb == null ? '–' : signed(change.lb, d.round), 'lb', change.lb == null ? 'Needs a weigh-in a week ago' : `Now ${d.round(d.weightTrend(state.weights).at(-1).trend)} lb`, 'goal'),
    tile('Steps', now.steps == null ? '–' : whole(now.steps), 'a day', against(now.steps, before.steps, whole, 'From Google Health'), 'burned'))) : null;

  // ---- Weight
  const trend = d.weightTrend(state.weights);
  const at = new Map(trend.map((t) => [t.day, t]));
  const latest = trend.at(-1);
  const inRange = trend.filter((t) => t.day >= days[0]);
  const across = insights.weightChanges(state.weights, today, [range])[0].lb;
  const moved = across ?? (inRange.length > 1 ? inRange.at(-1).trend - inRange[0].trend : null);
  const follows = !state.targets?.kcal || !state.profile || d.recentWeight(state.weights, today) === null ? null
    : state.targets.auto ? 'Your calorie target follows this trend.' : 'You set your own calorie target, so your weight doesn’t change it.';
  const reach = insights.goalDate(state, today);
  const changes = insights.weightChanges(state.weights, today).filter((c) => c.lb !== null);
  const goalLb = state.profile?.goalLb;
  const weight = card({
    title: 'Weight', line: true, unit: 'lb', color: 'goal', text: d.round, tall: 150, top: [button('Log weight', logWeight, 'quiet slim')],
    big: latest ? `${d.round(latest.trend)} lb` : '', small: moved === null ? 'smoothed trend' : `${signed(moved, d.round)} lb ${across === null ? `since ${words(inRange[0].day, { month: 'short', day: 'numeric' })}` : `in ${range} days`}`,
    points: days.map((day) => ({ day, value: at.get(day)?.lb ?? null, trend: at.get(day)?.trend ?? null })),
    // A far-off goal would squash the line flat, so it's drawn only once it's near and named either way.
    ref: goalLb && latest ? { name: 'Goal', value: goalLb, hidden: Math.abs(goalLb - latest.trend) > 6, note: Math.abs(latest.trend - goalLb) >= 0.1 ? `, ${d.round(Math.abs(latest.trend - goalLb))} lb to go` : '' } : null,
    empty: latest ? 'No weigh-ins in this range.' : 'Weigh-ins from Google Health show up here, or log one yourself. A few times a week is enough. The trend line smooths out daily swings from water and salt.',
    extra: [...(changes.length > 1 ? [el('div', { className: 'spans' }, changes.map((c) => el('p', {}, el('span', `${c.span} days`), el('b', `${signed(c.lb, d.round)} lb`))))] : []),
      ...(reach ? [small(`At your real pace of ${d.round(Math.abs(reach.perWeek))} lb a week, you’d reach ${state.profile.goalLb} lb around ${words(reach.day, { month: 'long', day: 'numeric', year: reach.day.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric' })}.`)] : []),
      ...(follows ? [small(follows)] : [])],
  });

  // ---- Measured burn and the weekly check-in
  const got = insights.checkIn(state, today);
  const burnCard = () => {
    if (got.why === 'profile') return el('section', { className: 'metric' }, el('h2', 'Measured burn'), small('Finish About you in Settings, and the app can work out your real burn from your weight and food.'), button('Open Targets', () => openSettings('targets'), 'quiet slim'));
    if (!got.ready) {
      const have = got.have;
      const steps = [['Weigh-ins', have.weighIns, insights.NEEDS.weighIns], ['Days between the first and last', have.span, insights.NEEDS.span], ['Days fully logged', have.logged, insights.NEEDS.logged]];
      return el('section', { className: 'metric' }, el('h2', 'Measured burn'),
        small(got.why === 'noisy' ? 'Your recent weigh-ins jump around too much for a fair number. A few more, at the same time of day, will settle it.' : 'Your real burn, worked out from what you eat and how your weight moves. It needs a little more from the last four weeks:'),
        ...(got.why === 'noisy' ? [] : steps.map(([label, n, need]) => el('div', { className: 'need' }, el('span', label), el('span', n >= need ? `${n} ✓` : `${n} of ${need}`), el('progress', { className: 'goal', max: need, value: Math.min(n, need) })))),
        ...(got.why === 'data' && steps.every(([, n, need]) => n >= need) ? [small('Too many days have nothing logged, or only part of the day.')] : []));
    }
    const fixed = got.guess + (state.profile.burnFix || 0);
    return el('section', { className: 'metric' }, el('h2', 'Measured burn'), el('p', { className: 'headline' }, el('strong', `${tens(got.kcal)} a day`), el('span', `give or take ${tens(got.margin)}`)),
      small(`You ate ${tens(got.eaten)} a day and your weight moved ${signed(got.perWeek, d.round)} lb a week. The app’s estimate for the same days is ${tens(fixed)}.`),
      small(got.manual ? 'You set your own calorie target, so this doesn’t change it.' : got.change ? 'Your weekly check-in is ready.' : got.floored ? 'Your target is already at the safe minimum.' : 'That’s within the normal error, so your target stays as it is.'),
      ...(got.skipped ? [small(`${got.skipped} partly logged ${got.skipped === 1 ? 'day was' : 'days were'} left out.`)] : []));
  };

  // ---- Energy: eaten, burned, or the difference
  const eaten = mean(logged, (r) => r.sum.kcal ?? null);
  const goal = mean(logged.length ? logged : table, (r) => r.target?.kcal ?? null);
  const balance = (r) => (r.logged && r.burned != null && r.day !== today && !r.partial.has('kcal') ? (r.sum.kcal || 0) - r.burned : null);
  const gap = mean(table, balance);
  // Without a profile there is no resting burn to add, so only the active part is shown.
  const spent = (r) => (state.profile ? r.burned : r.active);
  const burned = mean(past, spent);
  const active = mean(past, (r) => r.active);
  const chooseEnergy = seg([['eaten', 'Eaten'], ['burned', 'Burned'], ['balance', 'Difference']], energy, 'Which calories');
  chooseEnergy.onchange = () => { energy = chooseEnergy.value; redraw(); };
  const energyCard = card({ title: 'Calories', pick: chooseEnergy, unit: 'cal', ...{
    eaten: {
      extra: eatenHere.length ? [where('kcal')] : [], color: 'kcal', big: eaten === null ? '–' : `${whole(eaten)} a day`, small: `${logged.length} of ${past.length} days logged`,
      points: show(table, (r) => (r.logged ? r.sum.kcal ?? null : null)).map((p) => ({ ...p, partial: p.rows.some((r) => r.partial.has('kcal')) })),
      ref: goal ? { name: 'Average target', value: goal } : null, empty: 'Nothing logged in this range yet.',
    },
    burned: {
      color: 'burned', big: burned === null ? '–' : `${whole(burned)} a day`, small: state.profile && active !== null ? `${whole(active)} of it from activity` : 'active calories, from Google Health',
      points: show(table, spent), empty: 'No activity synced for this range yet.',
    },
    balance: {
      color: (v) => (v > 0 ? 'orange' : 'blue'), big: gap === null ? '–' : `${whole(Math.abs(gap))} ${gap <= 0 ? 'under' : 'over'} a day`,
      small: gap === null ? '' : `about ${d.round(Math.abs(gap) / 500)} lb a week ${gap <= 0 ? 'lost' : 'gained'}, if the tracker is right`,
      points: show(table, balance), empty: state.profile ? 'This needs a finished day with both food and Google Health activity.' : 'Finish About you in Settings to see this.',
    },
  }[energy] });

  // ---- One nutrient
  const [, title, unit] = d.NUTRIENTS.find(([k]) => k === nutrient);
  const choose = el('select', { onchange: () => { nutrient = choose.value; redraw(); } }, d.NUTRIENTS.filter(([k]) => k !== 'kcal').map(([k, text]) => el('option', { value: k, textContent: text })));
  choose.value = nutrient;
  choose.setAttribute('aria-label', 'Nutrient');
  const amount = (r) => (nutrient === 'water' ? r.sum.water ?? null : r.logged ? r.sum[nutrient] ?? null : null);
  const average = mean(past, amount);
  const aim = mean(logged.length ? logged : table, (r) => r.target?.[nutrient] ?? d.DAILY_VALUES[nutrient] ?? null);
  const nutrientCard = card({
    title: 'Nutrients', top: [choose], extra: eatenHere.length ? [where(nutrient)] : [], unit, color: d.tone(nutrient), big: average === null ? '–' : `${whole(average)} ${unit} a day`, small: title,
    points: show(table, amount).map((p) => ({ ...p, partial: p.rows.some((r) => r.partial.has(nutrient)) })), ref: aim ? { name: ['sodium', 'satfat'].includes(nutrient) ? 'Limit' : 'Target', value: aim } : null, empty: `No ${title.toLowerCase()} recorded in this range.`,
  });

  // ---- Steps, sleep and resting heart rate
  const bodyOn = new Map(state.body.map((b) => [b.id, b]));
  const chooseHealth = seg([['steps', 'Steps'], ['sleep', 'Sleep'], ['resting', 'Resting heart']], health, 'Which health number');
  chooseHealth.onchange = () => { health = chooseHealth.value; redraw(); };
  const read = { steps: (r) => r.steps, sleep: (r) => (bodyOn.get(r.day)?.sleep > 0 ? bodyOn.get(r.day).sleep / 60 : null), resting: (r) => bodyOn.get(r.day)?.resting ?? null }[health];
  const typical = mean(health === 'steps' ? past : table, read);
  const beats = table.map((r, i) => ({ day: r.day, value: read(r), trend: read(r) == null ? null : mean(table.slice(Math.max(0, i - 6), i + 1), read) }));
  const healthCard = card({ title: 'Health', pick: chooseHealth, ...{
    steps: { unit: 'steps', color: 'burned', big: typical === null ? '' : `${whole(typical)} a day`, small: 'from Google Health', points: show(table, read), empty: 'No steps synced for this range yet.' },
    sleep: { color: 'work', text: clock, tick: (t) => `${t} h`, big: typical === null ? '' : `${clock(typical)} a night`, small: 'time asleep, naps included', points: show(table, read), empty: 'No sleep from Google Health in this range yet. Wear your Fitbit to bed, then tap Sync now in Settings.' },
    resting: { unit: 'bpm', line: true, color: 'burned', big: typical === null ? '' : `${whole(typical)} bpm`, small: 'average, with a 7-day line', points: beats, empty: 'No resting heart rate from Google Health in this range yet.' },
  }[health] });

  // ---- Patterns
  const p = insights.patterns(state, days, today, targetFor);
  const order = [1, 2, 3, 4, 5, 6, 0];
  const top = Math.max(...p.meals.map((m) => m.share), 0.01);
  const patternCard = p.days < 7 ? el('section', { className: 'metric' }, el('h2', 'Patterns'), small(`These need at least 7 logged days in the range. You have ${p.days}.`))
    : el('section', { className: 'metric' }, el('h2', 'Patterns'),
      p.gap !== null ? el('p', { className: 'finding' }, Math.abs(p.gap) < 75 ? 'You eat about the same on weekends as on weekdays.' : `On weekends you eat about ${tens(Math.abs(p.gap))} calories ${p.gap > 0 ? 'more' : 'less'} a day than on weekdays.`) : null,
      p.byWeekday.filter((w) => w.kcal != null).length > 4 ? chart({ points: order.map((i) => ({ day: '', value: p.byWeekday[i].kcal })), names: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], color: 'kcal', tall: 120, ref: goal ? { value: goal } : null, label: `Average calories by day of the week: ${order.map((i) => (p.byWeekday[i].kcal == null ? '' : `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][i]} ${whole(p.byWeekday[i].kcal)}`)).filter(Boolean).join(', ')}` }) : null,
      el('h3', 'Where your calories go'), ...p.meals.map((m) => el('div', { className: 'need' }, el('span', m.meal), el('span', `${whole(m.kcal)} cal, ${Math.round(m.share * 100)}%`), el('progress', { className: 'kcal', max: top, value: m.share }))),
      ...(p.links.length ? [el('h3', 'Foods that go with bigger or smaller days'), ...p.links.map((l) => el('div', { className: 'line' }, el('span', {}, l.name, el('span', { className: 'small', textContent: `on ${l.days} days` })), el('span', `${signed(l.by, tens)} cal`))), small('Compared with similar days without them. It shows what goes together, not what causes it.')] : []));

  const ranges = seg([[7, '7 days'], [30, '30 days'], [90, '90 days']], range, 'Range');
  ranges.onchange = () => { range = ranges.value; redraw(); status(range); };
  ranges.classList.add('ranges');
  const open = window.scrollY;
  root.replaceChildren(...[got.change ? checkInCard(got, today, false) : null, week, ranges, weight, energyCard, nutrientCard, patternCard, healthCard, burnCard(),
    small(`Averages leave out today, since it isn’t finished.${weekly ? ' At 90 days, each column is one week’s daily average.' : ''}`)].filter(Boolean));
  window.scrollTo(0, open);
}
