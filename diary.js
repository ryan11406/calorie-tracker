// Diary arithmetic, shared by the app and its tests. A nutrient that isn't known is left out, never zero.
export const NUTRIENTS = [
  ['kcal', 'Calories', ''], ['protein', 'Protein', 'g'], ['carbs', 'Carbs', 'g'], ['fat', 'Fat', 'g'],
  ['fiber', 'Fiber', 'g'], ['sugar', 'Sugar', 'g'], ['satfat', 'Saturated fat', 'g'], ['sodium', 'Sodium', 'mg'],
  ['potassium', 'Potassium', 'mg'], ['calcium', 'Calcium', 'mg'], ['iron', 'Iron', 'mg'], ['vitaminD', 'Vitamin D', 'mcg'],
  ['caffeine', 'Caffeine', 'mg'], ['water', 'Water', 'fl oz'],
];
// FDA Daily Values for adults, used for the Nutrients bars where you have no target of your own.
export const DAILY_VALUES = { fiber: 28, satfat: 20, sodium: 2300, potassium: 4700, calcium: 1300, iron: 18, vitaminD: 20 };
// Which colour a nutrient wears: its own for calories and macros, else one for goals and one for limits.
const LIMITS = ['sugar', 'satfat', 'sodium'];
export function tone(key, value = 0, goal = 0) {
  if (goal && value > goal && (key === 'kcal' || LIMITS.includes(key))) return 'over';
  return ['kcal', 'protein', 'carbs', 'fat'].includes(key) ? key : LIMITS.includes(key) ? 'limit' : 'goal';
}
export const KEYS = NUTRIENTS.map(([k]) => k);
export const MEALS = ['Breakfast', 'Lunch', 'Dinner', 'Snacks'];
export const OUNCE = 28.349523;

export const round = (n) => Math.round(n * 10) / 10;
const known = (v) => v !== '' && v != null && Number.isFinite(Number(v)) && Number(v) >= 0;
export function clean(nutrients) {
  return Object.fromEntries(KEYS.filter((k) => known(nutrients[k])).map((k) => [k, Number(nutrients[k])]));
}
export const scale = (nutrients, by) => Object.fromEntries(Object.entries(nutrients).map(([k, v]) => [k, v * by]));

// A food's nutrients are per one base amount; each serving is a multiple of that base.
export function servingsPer100g(name, grams) {
  const list = [{ label: 'g', factor: 0.01 }, { label: 'oz', factor: OUNCE / 100 }];
  if (grams > 0) list.unshift({ label: name || `serving (${round(grams)} g)`, factor: grams / 100 });
  return list;
}

export const gramUnit = (food) => food.servings.findIndex((s) => s.label === 'g');
// Adds gram and ounce units once we know what the food's first serving weighs.
export function withGrams(food, grams) {
  if (gramUnit(food) >= 0 || !(grams > 0)) return food;
  const per = food.servings[0].factor / grams;
  return { ...food, weight: grams, servings: [...food.servings, { label: 'g', factor: per }, { label: 'oz', factor: per * OUNCE }] };
}
export function itemGrams({ food, unit, qty }) {
  const g = gramUnit(food);
  return g < 0 ? undefined : (qty * food.servings[unit].factor) / food.servings[g].factor;
}

// Must match FIELDS in tools/build-foods.py.
const GENERIC_FIELDS = ['kcal', 'protein', 'carbs', 'fat', 'fiber', 'sugar', 'satfat', 'sodium', 'potassium', 'calcium', 'iron', 'vitaminD', 'caffeine'];
export function fromGeneric([id, name, values, portions]) {
  return {
    id: 'usda-' + id, name, source: 'USDA FoodData Central',
    nutrients: clean(Object.fromEntries(GENERIC_FIELDS.map((k, i) => [k, values[i]]))),
    servings: [...portions.map(([label, grams]) => ({ label, factor: grams / 100 })), ...servingsPer100g()],
  };
}

export function fromOpenFoodFacts(code, p) {
  const n = p.nutriments || {};
  // Open Food Facts lists minerals and vitamins in grams per 100 g.
  const times = (v, by) => (known(v) ? Number(v) * by : undefined);
  return {
    id: 'off-' + code, source: 'Open Food Facts',
    name: [p.brands, p.product_name].filter(Boolean).join(' · ') || 'Unnamed product',
    nutrients: clean({
      kcal: n['energy-kcal_100g'], protein: n.proteins_100g, carbs: n.carbohydrates_100g, fat: n.fat_100g,
      fiber: n.fiber_100g, sugar: n.sugars_100g, satfat: n['saturated-fat_100g'], sodium: times(n.sodium_100g, 1000),
      potassium: times(n.potassium_100g, 1000), calcium: times(n.calcium_100g, 1000), iron: times(n.iron_100g, 1000),
      vitaminD: times(n['vitamin-d_100g'], 1e6), caffeine: times(n.caffeine_100g, 1000),
    }),
    servings: servingsPer100g(p.serving_size, Number(p.serving_quantity)),
  };
}

// FatSecret lets an app keep only its IDs; names and numbers must be fetched again within 24 hours.
// So those foods are saved as a stub (ID, what you typed, your amount) and filled in from a short-lived copy.
export const isRemote = (food) => food.id.startsWith('fs-');
export const SHORT_LIFE = 23 * 3600000;

export function fromFatSecret(f) {
  const all = [f.servings?.serving || []].flat();
  // "100 g" style rows are dropped because grams are added below.
  const named = all.filter((s) => s.measurement_description !== 'g');
  const list = named.length ? named : all;
  const base = list[0];
  if (!base) return null;
  const amount = (s) => (Number(s.metric_serving_amount) > 0 ? Number(s.metric_serving_amount) * (s.metric_serving_unit === 'oz' ? OUNCE : 1) : 0);
  const sameKind = (s) => amount(s) && amount(base) && (s.metric_serving_unit === 'ml') === (base.metric_serving_unit === 'ml');
  const servings = list.map((s) => ({
    id: String(s.serving_id), label: s.serving_description || '1 serving',
    factor: s === base ? 1 : sameKind(s) ? amount(s) / amount(base) : Number(s.calories) / Number(base.calories),
  })).filter((s) => s.factor > 0 && Number.isFinite(s.factor));
  const food = {
    id: 'fs-' + f.food_id, source: 'fatsecret', name: [f.brand_name, f.food_name].filter(Boolean).join(' · '), servings,
    nutrients: clean({
      kcal: base.calories, protein: base.protein, carbs: base.carbohydrate, fat: base.fat, fiber: base.fiber, sugar: base.sugar,
      satfat: base.saturated_fat, sodium: base.sodium, potassium: base.potassium, calcium: base.calcium, iron: base.iron,
    }),
  };
  return base.metric_serving_unit === 'ml' ? food : withGrams(food, amount(base));
}

// The search reply alone is enough to log calories and macros if the full details can't be had.
export function fromSearch(f) {
  const text = f.food_description || '';
  const label = /^Per (.+?) - /.exec(text)?.[1] || '1 serving';
  const n = (name) => new RegExp(`${name}: ([\\d.]+)`).exec(text)?.[1];
  const food = {
    id: 'fs-' + f.food_id, source: 'fatsecret', name: [f.brand_name, f.food_name].filter(Boolean).join(' · '),
    nutrients: clean({ kcal: n('Calories'), fat: n('Fat'), carbs: n('Carbs'), protein: n('Protein') }), servings: [{ label, factor: 1 }], brief: true,
  };
  return withGrams(food, Number(/^([\d.]+)\s*g$/.exec(label)?.[1]));
}

export function stripFood(food) {
  if (!isRemote(food)) return food;
  const { id, typed, weight, favorite } = food;
  return { id, source: 'fatsecret', typed, weight, favorite };
}
export function stripItem(item) {
  if (!isRemote(item.food)) return item;
  const s = item.food.waiting ? null : item.food.servings[item.unit];
  return { ...item, food: stripFood(item.food), unit: 0, serving: s ? s.id || s.label : item.serving };
}
export function fillFood(food, details) {
  if (!isRemote(food)) return food;
  const { typed, weight, favorite } = food;
  const got = details.get(food.id);
  if (!got) return { ...food, name: typed || 'Restaurant food', nutrients: {}, servings: [{ label: 'serving', factor: 1 }], waiting: true };
  return { ...withGrams(got, weight), typed, favorite };
}
export function fillItem(item, details) {
  if (!isRemote(item.food)) return item;
  const food = fillFood(item.food, details);
  return { ...item, food, unit: Math.max(0, food.servings.findIndex((s) => (s.id || s.label) === item.serving)) };
}

export function makeEntry(food, unit, qty, date, meal, id = crypto.randomUUID(), at = Date.now()) {
  const { id: foodId, name, source, nutrients, servings, typed, weight, waiting } = food;
  const extra = isRemote(food) ? { typed, weight, waiting } : {};
  return { id, at, date, meal, qty, unit, food: { id: foodId, name, source, nutrients, servings, ...extra } };
}
export const entryNutrients = (e) => scale(e.food.nutrients, e.qty * e.food.servings[e.unit].factor);
export function amountText(e) {
  if (e.food.waiting) return `${round(e.qty)} ${/^(g|oz)$/.test(e.serving) ? e.serving : '×'}, needs a connection`;
  const { label } = e.food.servings[e.unit];
  if (/^(g|oz|fl oz)$/.test(label)) return `${round(e.qty)} ${label}`;
  if (label === 'serving') return `${round(e.qty)} serving${e.qty === 1 ? '' : 's'}`;
  return e.qty === 1 ? label : `${Math.round(e.qty * 100) / 100} × ${label}`;
}

// Totals plus which nutrients are incomplete because some entry doesn't list them.
export function totals(entries) {
  const sum = {};
  const partial = new Set();
  for (const e of entries) {
    const n = entryNutrients(e);
    const isDrink = e.meal === 'Water';
    for (const k of KEYS) {
      if (k in n) sum[k] = (sum[k] || 0) + n[k];
      else if (!isDrink && k !== 'water') partial.add(k);
    }
  }
  return { sum, partial };
}

// Latest use of each food, newest first, so a repeat is one tap.
const countsAsFood = (e) => e.meal !== 'Water' && e.food.name !== 'Quick add';
export function recents(entries, limit = 30) {
  const seen = new Map();
  for (const e of [...entries].sort((a, b) => b.at - a.at)) if (countsAsFood(e) && !seen.has(e.food.id)) seen.set(e.food.id, e);
  return [...seen.values()].slice(0, limit);
}

// What you usually have at this meal. Each past use counts, fading by half every two weeks,
// and uses at the same meal count three times as much.
export function usual(entries, meal, today, limit = 30) {
  const score = new Map();
  for (const e of entries) {
    const age = (Date.parse(today) - Date.parse(e.date)) / 86400000;
    if (countsAsFood(e) && age >= 0 && age < 120) score.set(e.food.id, (score.get(e.food.id) || 0) + (e.meal === meal ? 3 : 1) * 0.5 ** (age / 14));
  }
  const latest = recents(entries, Infinity);
  // The amount offered is the last one used at this meal, if there is one.
  const atMeal = new Map(recents(entries.filter((e) => e.meal === meal), Infinity).map((e) => [e.food.id, e]));
  return latest.map((e) => atMeal.get(e.food.id) || e).sort((a, b) => (score.get(b.food.id) || 0) - (score.get(a.food.id) || 0)).slice(0, limit);
}

// Which foods a nutrient came from, biggest first, plus foods that don't list it.
export function contributors(entries, key) {
  const by = new Map();
  const unlisted = new Set();
  for (const e of entries) {
    if (e.meal === 'Water' && key !== 'water') continue;
    const amount = entryNutrients(e)[key];
    if (amount === undefined) { if (key !== 'water') unlisted.add(e.food.name); continue; }
    const row = by.get(e.food.id) || { name: e.food.name, amount: 0, times: 0 };
    row.amount += amount;
    row.times += 1;
    by.set(e.food.id, row);
  }
  const rows = [...by.values()].filter((r) => r.amount > 0).sort((a, b) => b.amount - a.amount);
  return { rows, total: rows.reduce((t, r) => t + r.amount, 0), unlisted: [...unlisted] };
}

export function quickFood(nutrients, name) {
  return { id: 'quick-' + crypto.randomUUID(), name: name || 'Quick add', source: 'Quick add', nutrients: clean(nutrients), servings: [{ label: 'serving', factor: 1 }] };
}

// A copy is a different meal, so it doesn't carry the photo.
export const copyEntries = (entries, date, meal) => entries.map(({ photo, ...e }, i) => ({ ...e, id: crypto.randomUUID(), at: Date.now() + i, date, meal: meal || e.meal }));

// How much of a marinade ends up in the food. Meat takes up a few percent of its own raw weight
// (3 to 4% for chicken in lab studies), so the rest of a drained marinade isn't eaten.
export const UPTAKE = 0.05;
export function marinadeKept({ total, meat, mode, leftover }) {
  if (mode === 'all' || !(total > 0)) return 1;
  if (leftover >= 0) return Math.max(0, Math.min(1, (total - leftover) / total));
  return meat > 0 ? Math.min(1, (meat * UPTAKE) / total) : 0.2;
}

// A recipe lists a nutrient only when its ingredients do. keep is the share of an ingredient that is eaten.
export function recipeFood(id, name, items, portions, cookedGrams) {
  const parts = items.map((i) => (itemGrams(i) ?? NaN) * (i.keep ?? 1));
  const all = parts.reduce((a, b) => a + (b || 0), 0);
  const total = cookedGrams > 0 ? cookedGrams : parts.every((g) => g >= 0) ? parts.reduce((a, b) => a + b, 0) : 0;
  const nutrients = {};
  for (const k of KEYS) {
    const values = items.map((i) => { const v = entryNutrients(i)[k]; return v === undefined ? v : v * (i.keep ?? 1); });
    // A pinch of something with no figure doesn't hide the rest.
    const blank = items.reduce((t, i, n) => t + (values[n] === undefined ? parts[n] || Infinity : 0), 0);
    if (values.length && (blank === 0 || blank <= all * 0.02)) nutrients[k] = values.reduce((a, b) => a + (b ?? 0), 0) / portions;
  }
  return withGrams({ id, name, source: 'My recipe', nutrients, servings: [{ label: 'serving', factor: 1 }] }, total / portions);
}

// USDA's plain version of a food often ends with one of these.
const plainName = (name) => name.replace(/ \(general\)$/, '').replace(/,? (unspecified fat( type)?|unspecified as to fat)\b/i, '');
// One spelling for singular and plural: potatoes, berries, sandwiches.
const stem = (w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w).replace(/(?<=..)ie$|(?<=...)i$/, 'y').replace(/(?<=o)e$/, '').replace(/(?<=ch|sh|x)e$/, '');
// "Steak sauce" is a sauce and "Beef, steak" is a steak: each part of a name is about its last word.
const isAbout = (name, word) => plainName(name).toLowerCase().split(',').some((part) => stem(part.split(/ (?:with|and|or|in|on|for|from|made)\b/)[0].trim().split(/[^a-z0-9%]+/).filter(Boolean).at(-1) || '').startsWith(word));
// Foods named by raw weight or as dry come second unless that's what was typed: most food is logged as eaten.
const uncookedOnly = (parts, words) => (parts.includes('weight') || parts.at(-1) === 'dry') && !words.some((w) => ['raw', 'dry', 'uncooked'].includes(w));
const ODD = /^(skin|feet|foot|neck|back|tail|liver|heart|gizzard|meatless|bacon)$/;
export function search(foods, query, limit = 30) {
  const split = (text) => text.toLowerCase().split(/[^a-z0-9%]+/).filter(Boolean).map(stem);
  const words = split(query);
  if (!words.length) return [];
  const hits = [];
  for (const food of foods) {
    const parts = split(plainName(food.name));
    let score = 0;
    for (const w of words) {
      const exact = parts.indexOf(w);
      const at = exact >= 0 ? exact : parts.findIndex((p) => p.startsWith(w));
      if (at < 0) { score = -1; break; }
      // Whole words early in the name count most.
      score += at + (exact >= 0 ? 0 : 6);
    }
    if (score < 0) continue;
    // "Milk (general)" and "Banana, raw" are what a bare word usually means.
    if (/\(general\)$|, raw$/.test(food.name)) score -= 3;
    if (parts.join(' ') === words.join(' ')) score -= 10;
    if (!isAbout(food.name, words.at(-1))) score += 5;
    if (uncookedOnly(parts, words)) score += 5;
    // Odd cuts and imitations shouldn't lead a plain search like "chicken".
    if (parts.length === 2 && words.length === 1 && ODD.test(parts[1])) score += 8;
    hits.push([score + parts.length, food]);
  }
  return hits.sort((a, b) => a[0] - b[0] || a[1].name.length - b[1].name.length).slice(0, limit).map(([, f]) => f);
}

// Letters to add, drop or change to turn one word into the other.
function typos(a, b) {
  let row = [...b, ''].map((_, i) => i);
  for (let i = 1; i <= a.length; i++) row = row.reduce((next, up, j) => [...next, j ? Math.min(up + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) : i], []);
  return row.at(-1);
}
// Your own foods are few and typed by hand, so they're found even when misspelled ("shepard's pie") or when
// the search has an extra word such as the store. Exact matches come first.
export function searchOwn(foods, query, limit = 30) {
  const exact = search(foods, query, limit);
  const split = (text) => text.toLowerCase().replace(/['’]/g, '').split(/[^a-z0-9%]+/).filter(Boolean).map(stem);
  const words = split(query);
  const main = words.reduce((a, b) => (b.length > a.length ? b : a), '');
  const close = [];
  for (const food of foods) {
    if (exact.includes(food)) continue;
    const parts = split(food.name);
    const has = (w) => parts.some((p) => p.startsWith(w) || typos(w, p) <= (Math.min(w.length, p.length) >= 7 ? 2 : Math.min(w.length, p.length) >= 5 ? 1 : 0));
    const cover = words.filter(has).length / (words.length || 1);
    if (cover > 0.6 || (cover >= 0.5 && has(main))) close.push([cover, food]);
  }
  return [...exact, ...close.sort((a, b) => b[0] - a[0]).map(([, f]) => f)].slice(0, limit);
}

// Matches a recipe ingredient to a food, or to nothing: a wrong match is worse than asking.
const FILLER = new Set(['raw', 'cooked', 'fresh', 'freshly', 'dried', 'dry', 'plain', 'whole', 'large', 'small', 'medium', 'ground', 'general', 'and', 'or', 'of', 'the', 'with', 'in', 'from', 'spice', 'kosher', 'sea', 'table']);
const GROUPS = new Set(['fish', 'beef', 'pork', 'cheese', 'sugar', 'cream', 'yogurt', 'egg', 'pasta', 'noodle', 'bean', 'nut', 'seed', 'lamb', 'shellfish', 'potato', 'pepper', 'all', 'purpose'].map((w) => stem(w)));
// A recipe gives an uncooked and a cooked weight; the one to use depends on which food was matched.
export const isUncooked = (food) => /raw weight$|(?<!from )\braw$|, dry$/i.test(food.name);
export function matchIngredient(foods, names) {
  const split = (text) => text.toLowerCase().split(/[^a-z0-9%]+/).filter(Boolean).map(stem);
  for (const name of names) {
    const exact = foods.find((f) => f.name.toLowerCase() === name.trim().toLowerCase());
    if (exact) return exact;
    const words = split(name);
    const key = words.filter((w) => !FILLER.has(w));
    if (!key.length) continue;
    let best = null;
    for (const food of foods) {
      // Mixed dishes such as "Fish, tofu, and vegetables" are never an ingredient.
      if (/, and /.test(food.name) || (/ with /.test(food.name) && !/ with /i.test(name))) continue;
      const parts = split(plainName(food.name));
      if (!key.every((w) => parts.includes(w))) continue;
      // What the food mainly is must be what was asked for: "flour" is not "Tortilla, flour".
      if (!split(plainName(food.name).split(',')[0]).every((w) => words.includes(w) || FILLER.has(w) || GROUPS.has(w))) continue;
      // Uncooked weights are only for recipes that ask for them.
      if (uncookedOnly(parts, words)) continue;
      const score = relevance(name, { name: food.name }) + (words.join(' ') === parts.join(' ') ? 1 : 0) - (words.includes('cooked') === parts.includes('raw') ? 0.3 : 0);
      if (!best || score > best.score) best = { food, score };
    }
    if (best) return best.food;
  }
  return null;
}

// Baseline activity as a share of resting burn. Same levels Cronometer documents.
// Common US chains offered in the Restaurant tab. Any other can be added on the phone.
export const CHAINS = ['Arby\'s', 'Burger King', 'Chick-fil-A', 'Chipotle', 'Costco', 'Culver\'s', 'Domino\'s', 'Dunkin\'', 'Five Guys', 'In-N-Out', 'Jack in the Box', 'KFC', 'McDonald\'s', 'Mendocino Farms', 'Panda Express', 'Panera Bread', 'Pizza Hut', 'Poke Works', 'Popeyes', 'Shake Shack', 'Starbucks', 'Subway', 'Sweetgreen', 'Taco Bell', 'Wendy\'s', 'Whataburger'];
// Used to tell restaurants from grocery brands, which FatSecret mixes together.
const RESTAURANTS = [...CHAINS, 'A&W', 'Applebee\'s', 'Auntie Anne\'s', 'Baja Fresh', 'Baskin-Robbins', 'Bob Evans', 'Bojangles', 'Bonefish Grill', 'Boston Market', 'Buffalo Wild Wings', 'BJ\'s Restaurant', 'California Pizza Kitchen', 'Captain D\'s', 'Caribou Coffee', 'Carl\'s Jr', 'Carrabba\'s', 'Cava', 'Checkers', 'Cheesecake Factory', 'Chevys', 'Chili\'s', 'Chuck E. Cheese', 'Church\'s', 'Cinnabon', 'Corner Bakery', 'Cracker Barrel', 'Dairy Queen', 'Del Taco', 'Denny\'s', 'Einstein Bros', 'El Pollo Loco', 'Firehouse Subs', 'Freddy\'s', 'Fuddruckers', 'Golden Corral', 'The Habit', 'Hardee\'s', 'IHOP', 'Jamba', 'Jason\'s Deli', 'Jersey Mike\'s', 'Jimmy John\'s', 'Krispy Kreme', 'Krystal', 'Little Caesars', 'Long John Silver\'s', 'LongHorn Steakhouse', 'Maggiano\'s', 'McAlister\'s', 'Moe\'s Southwest', 'Mod Pizza', 'Noodles & Company', 'Nando\'s', 'O\'Charley\'s', 'Olive Garden', 'On The Border', 'Outback Steakhouse', 'Papa John\'s', 'Papa Murphy\'s', 'Peet\'s Coffee', 'Perkins', 'P.F. Chang\'s', 'Pei Wei', 'Pollo Tropical', 'Portillo\'s', 'Potbelly', 'Qdoba', 'Quiznos', 'Raising Cane\'s', 'Red Lobster', 'Red Robin', 'Round Table Pizza', 'Rubio\'s', 'Ruby Tuesday', 'Sbarro', 'Schlotzsky\'s', 'Smashburger', 'Smoothie King', 'Sonic', 'Steak \'n Shake', 'TGI Friday', 'Taco Cabana', 'Texas Roadhouse', 'Tim Hortons', 'Tropical Smoothie', 'Veggie Grill', 'Waffle House', 'White Castle', 'Wienerschnitzel', 'Wingstop', 'Yard House', 'Zaxby\'s', 'Zoes Kitchen'];
const plain = (text) => String(text || '').toLowerCase().replace(/^the /, '').replace(/[^a-z0-9]/g, '');
export const sameChain = (brand, chain) => !!plain(chain) && plain(brand).startsWith(plain(chain));
export const isRestaurant = (brand, extra = []) => [...RESTAURANTS, ...extra].some((c) => sameChain(brand, c));
export function chainsLike(query, extra = []) {
  const q = plain(query);
  const seen = new Set();
  return q.length < 2 ? [] : [...extra, ...RESTAURANTS].filter((c) => plain(c).includes(q) && !seen.has(plain(c)) && seen.add(plain(c))).sort((a, b) => plain(a).indexOf(q) - plain(b).indexOf(q)).slice(0, 4);
}

// The chain a map listing belongs to. Whole words only, so "Cavalli Pizza" isn't Cava.
export function chainAt(name, extra = []) {
  const words = String(name || '').toLowerCase().replace(/^the /, '').replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
  const starts = new Set(words.map((_, i) => words.slice(0, i + 1).join('')));
  return [...extra, ...RESTAURANTS].filter((c) => starts.has(plain(c))).sort((a, b) => plain(b).length - plain(a).length)[0] || null;
}
export function milesBetween(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 7917.5 * Math.asin(Math.sqrt(h));
}
// One row per chain, at its nearest spot. The ones you use come first, then known chains, then other brands.
export function nearbyChains(places, here, own = []) {
  const best = new Map();
  const others = new Set();
  for (const p of places) {
    const known = chainAt(p.name, own);
    const chain = known || (p.chain ? p.name : null);
    if (!chain) { others.add(plain(p.name)); continue; }
    const miles = milesBetween(here, p);
    const mine = own.some((c) => plain(c) === plain(chain));
    if (!(best.get(plain(chain))?.miles <= miles)) best.set(plain(chain), { chain, miles, mine, known: !!known, lat: p.lat, lon: p.lon, address: p.address || '' });
  }
  const order = (p) => (p.mine ? 0 : p.known ? 100 : 200) + p.miles;
  return { chains: [...best.values()].sort((a, b) => order(a) - order(b)), others: others.size };
}

// How well a food fits what was typed, whatever list it came from. Higher is better.
export function relevance(query, { name, brand = '', boost = 0 }) {
  const split = (text) => text.toLowerCase().replace(/['’]/g, '').split(/[^a-z0-9%]+/).filter(Boolean).map(stem);
  const words = split(query);
  const own = split(plainName(name)).filter((w) => !['raw', 'cooked', 'brewed', 'and', 'with', 'or', 'the', 'of'].includes(w));
  const maker = split(brand);
  const fit = (list, w) => (list.includes(w) ? 1 : list.some((x) => x.startsWith(w)) ? 0.8 : 0);
  let matched = 0;
  let makerHit = false;
  for (const w of words) {
    const inName = fit(own, w);
    const inMaker = fit(maker, w);
    if (inMaker) makerHit = true;
    matched += Math.max(inName, inMaker);
  }
  const extra = own.filter((x) => !words.some((w) => x.startsWith(w))).length;
  const cover = words.length ? matched / words.length : 0;
  return cover * 3 - Math.min(extra, 6) * 0.15 + (extra === 0 && cover > 0.99 && (makerHit || !maker.length) ? 0.4 : 0) + (own[0]?.startsWith(words[0]) ? 0.1 : 0) + (cover > 0.99 && split(name.split(/,| \(/)[0]).join(' ') === words.join(' ') ? 0.25 : 0) - (own.some((x, i) => ODD.test(x) && !words.includes(x) && !/^(not|eaten)$/.test(own[i + 1])) ? 0.4 : 0) - (maker.length && !makerHit ? 0.4 : 0) - (words.length && !fit(maker, words.at(-1)) && !isAbout(name, words.at(-1)) ? 0.35 : 0) - (uncookedOnly(split(name), words) ? 0.7 : 0) + boost;
}
export const covers = (query, food) => relevance(query, { ...food, boost: 0 }) > 1.55;

export const ACTIVITY = [[0.2, 'Sedentary: desk job (+20%)'], [0.375, 'Lightly active: exercise 1–3 days (+37.5%)'], [0.5, 'Moderately active: on your feet, or 3–5 days (+50%)'], [0.9, 'Very active: physical job or hard training (+90%)'], [0, 'None: only what the tracker measures']];
export const RATES = [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const AWAKE = 16 * 60;
const KCAL_PER_LB_WEEK = 500; // 3,500 kcal a pound, over 7 days
export const calorieFloor = (sex) => (sex === 'male' ? 1500 : 1200);

// Mifflin-St Jeor resting burn.
export function restingBurn({ sex, age, heightIn, weightLb }) {
  return 10 * weightLb * 0.45359237 + 6.25 * heightIn * 2.54 - 5 * age + (sex === 'male' ? 5 : -161);
}

// A day's burn. Tracker movement replaces the baseline guess calorie for calorie, and a workout
// replaces the share of baseline for the time it took, so nothing is counted twice.
export function energy(profile, burn) {
  const bmr = restingBurn(profile);
  const baseline = bmr * profile.activity;
  const workouts = (burn?.workouts || []).filter((w) => w.kcal > 0);
  const logged = workouts.reduce((t, w) => t + w.kcal, 0);
  const minutes = Math.min(AWAKE, workouts.reduce((t, w) => t + w.minutes, 0));
  const active = burn?.active ?? null;
  // The day's active total normally includes workouts. If a workout is bigger, the total hasn't caught up yet.
  const exercise = logged;
  const tracker = Math.max(0, (active ?? 0) - logged);
  const adjusted = Math.max(0, baseline * (1 - minutes / AWAKE) - tracker);
  // What your own weigh-ins say the estimate misses, once you've accepted it at a weekly check-in.
  const fix = profile.burnFix || 0;
  return { bmr, baseline, adjusted, tracker, exercise, fix, total: bmr + adjusted + tracker + exercise + fix, above: Math.max(0, adjusted + tracker + exercise - baseline) };
}

// Calorie plan from the profile: maintenance, less the deficit for the chosen pounds a week.
export function plan(profile) {
  const { sex, age, heightIn, weightLb, goalLb, rateLb } = profile;
  if (!(age >= 18 && age <= 100 && weightLb >= 66 && weightLb <= 700 && heightIn >= 47 && heightIn <= 91 && goalLb >= 66 && goalLb <= 700)) return { error: 'Check age (18 or over), height, weight and goal weight.' };
  const lowest = (18.5 * (heightIn * 0.0254) ** 2) / 0.45359237;
  if (goalLb < lowest && goalLb < weightLb) return { error: `That goal is in the underweight range for your height. The lowest I can plan for is ${Math.ceil(lowest)} lb. Below that, please talk to a doctor.` };
  const { bmr, baseline } = energy(profile);
  const maintain = bmr + baseline + (profile.burnFix || 0);
  const way = Math.sign(goalLb - weightLb);
  const rate = Math.min(rateLb, weightLb * 0.01);
  const change = way * rate * KCAL_PER_LB_WEEK;
  const floor = calorieFloor(sex);
  const raw = maintain + change;
  const kcal = Math.round(way < 0 ? Math.max(floor, raw) : raw);
  const pace = way < 0 ? Math.max(0, (maintain - kcal) / KCAL_PER_LB_WEEK) : rate;
  const protein = Math.round(1.6 * weightLb * 0.45359237);
  const fat = Math.round((kcal * 0.3) / 9);
  return {
    bmr, baseline, maintain, change, raw, floor, floored: way < 0 && raw < floor, slowed: rate < rateLb,
    weeks: way && pace > 0.01 ? Math.abs(goalLb - weightLb) / pace : null,
    targets: { kcal, protein, fat, carbs: Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4)), fiber: Math.round((kcal / 1000) * 14), sodium: 2300, water: 64 },
  };
}

// Eating more on some days of the week and less on the rest, for the same weekly total.
// shift: { days: [0 for Sunday … 6], extra }. The extra shrinks if the other days would drop below the safe minimum.
export function shiftFor(shift, kcal, floor, weekday) {
  const count = shift?.days?.length || 0;
  if (!count || count > 6 || !(shift.extra > 0)) return 0;
  const extra = Math.min(shift.extra, (Math.max(0, kcal - floor) * (7 - count)) / count);
  return Math.round(shift.days.includes(weekday) ? extra : (-extra * count) / (7 - count));
}
export const weekdayOf = (day) => new Date(`${day}T12:00:00Z`).getUTCDay();
// Protein stays the same every day. Carbs and fat take the change.
function withShift(targets, floor, weekday, base = targets.kcal) {
  const by = shiftFor(targets.shift, base, floor, weekday);
  if (!by) return targets;
  const rest = targets.kcal - (targets.protein || 0) * 4;
  const grow = rest > 0 ? Math.max(0, (rest + by) / rest) : 1;
  return { ...targets, kcal: targets.kcal + by, ...Object.fromEntries(['carbs', 'fat'].filter((k) => targets[k] !== undefined).map((k) => [k, targets[k] * grow])) };
}

// The target for one day. Calories burned above baseline are added when that setting is on,
// and the macros grow with them so their ratio stays the same.
export function dayTargets(targets, profile, burn, day) {
  if (!targets?.kcal) return targets;
  const full = burnedTargets(targets, profile, burn);
  return day && targets.shift ? withShift(full, calorieFloor(profile?.sex || 'male'), weekdayOf(day), targets.kcal) : full;
}
function burnedTargets(targets, profile, burn) {
  if (!profile?.addBurned) return targets;
  const { above } = energy(profile, burn);
  const p = targets.auto ? plan(profile) : null;
  const kcal = Math.round(p && !p.error ? (p.change < 0 ? Math.max(p.floor, p.raw + above) : p.raw + above) : targets.kcal + above);
  const grow = kcal / targets.kcal;
  return { ...targets, kcal, ...Object.fromEntries(['protein', 'carbs', 'fat'].filter((k) => targets[k] !== undefined).map((k) => [k, targets[k] * grow])) };
}

// ---- Trends ----
export const step = (day, by) => { const [y, m, dd] = day.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd + by)).toISOString().slice(0, 10); };
export const dayList = (last, count) => Array.from({ length: count }, (_, i) => step(last, i - count + 1));

export function dayTable({ entries, burns, ...plan }, days, targetFor) {
  const byDay = new Map(days.map((day) => [day, []]));
  entries.forEach((e) => byDay.get(e.date)?.push(e));
  const burnOn = new Map(burns.map((b) => [b.id, b]));
  return days.map((day) => {
    const list = byDay.get(day);
    const burn = burnOn.get(day);
    const { profile } = planOn(plan, day);
    return { day, ...totals(list), logged: list.some((e) => e.meal !== 'Water'), steps: burn?.steps ?? null, active: burn?.active ?? null, burned: profile && burn && burn.active != null ? energy(profile, burn).total : null, target: targetFor(day) };
  });
}

// Days as they are, or the average of the days that have a value in each week.
export function bucket(rows, get, weekly) {
  if (!weekly) return rows.map((r) => ({ day: r.day, value: get(r), rows: [r] }));
  const out = [];
  for (let end = rows.length; end > 0; end -= 7) {
    const group = rows.slice(Math.max(0, end - 7), end);
    const values = group.map(get).filter((v) => v != null);
    out.unshift({ day: group[0].day, value: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null, rows: group });
  }
  return out;
}

// Finished days keep the plan they had. Each change is kept with the day it started, and covers that day onward.
// The plan before the first change covers everything earlier.
export function keepPlan(plans, before, after, today) {
  const kept = plans.length || !(before.profile || before.targets) ? plans : [{ from: '', ...before }];
  return [...kept.filter((p) => p.from < today), { from: today, ...after }];
}
export function planOn({ plans = [], profile, targets }, day) {
  const p = plans.findLast((x) => x.from <= day) || plans[0];
  return { profile: p?.profile || profile, targets: p?.targets || targets };
}

// Keeps the plan on your current weight. Uses the smoothed trend, so one salty dinner doesn't move your target,
// and only a recent weigh-in: an old one may be further off than the weight you typed. Returns null when nothing changes.
export const recentWeight = (weights, today) => { const t = weightTrend(weights).at(-1); return t && t.day >= step(today, -30) ? Math.round(t.trend * 10) / 10 : null; };
export function followWeight({ profile, targets, weights }, today) {
  const weightLb = recentWeight(weights, today);
  if (!profile || weightLb === null || weightLb === profile.weightLb) return null;
  // Past the goal, the plan would flip from a deficit to a surplus. Hold steady there instead.
  const side = (lb) => Math.sign(profile.goalLb - lb);
  const reached = profile.rateLb > 0 && side(profile.weightLb) !== side(weightLb);
  const next = { ...profile, weightLb, ...(reached ? { rateLb: 0 } : {}) };
  const to = plan(next);
  if (to.error) return null;
  if (!targets?.auto) return { profile: next, targets, reached, moved: 0 };
  return { profile: next, reached, moved: to.targets.kcal - targets.kcal, targets: replan(targets, profile, to.targets) };
}
// Moves the numbers that came from the plan. One you changed yourself stays.
export function replan(targets, profile, to) {
  const was = plan(profile).targets || {};
  const moving = ['protein', 'fat', 'carbs', 'fiber'].filter((k) => targets[k] !== undefined && targets[k] === was[k]);
  return { ...targets, kcal: to.kcal, ...Object.fromEntries(moving.map((k) => [k, to[k]])) };
}

// Matches the phone's weigh-ins to what Google Health has for the days from first to last.
// One you logged here always wins. One that came from Google follows Google, so edits and deletions there carry over.
export function mergeWeights(weights, got, first, last) {
  const mine = new Set(weights.filter((w) => w.from !== 'google').map((w) => w.id));
  const put = got.filter((g) => g.date >= first && g.date <= last && g.lb >= 66 && g.lb <= 700 && !mine.has(g.date)).map((g) => ({ id: g.date, lb: g.lb, from: 'google' }));
  const kept = new Set(put.map((w) => w.id));
  return { put, remove: weights.filter((w) => w.from === 'google' && w.id >= first && w.id <= last && !kept.has(w.id)).map((w) => w.id) };
}

// Smoothed weight: each day the trend closes a tenth of the gap to the scale, so daily swings fade.
export function weightTrend(weights) {
  let trend = null;
  let last = null;
  return [...weights].sort((a, b) => a.id.localeCompare(b.id)).map(({ id, lb }) => {
    const gap = last ? Math.max(1, Math.round((Date.parse(id) - Date.parse(last)) / 86400000)) : 0;
    trend = trend === null ? lb : trend + (lb - trend) * (1 - 0.9 ** gap);
    last = id;
    return { day: id, lb, trend };
  });
}

// A clean axis. Columns always include zero; a weight line zooms to its own range.
export function axis(values, zoom) {
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (!zoom) { min = Math.min(0, min); max = Math.max(0, max); }
  const rough = (max - min || Math.abs(max) || 1) / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  const size = Math.max(zoom ? 1 : 0, [1, 2, 2.5, 5, 10].find((n) => n * power >= rough) * power);
  const from = Math.floor(min / size) * size;
  const to = Math.max(from + size, Math.ceil(max / size) * size);
  return { min: from, max: to, ticks: Array.from({ length: Math.round((to - from) / size) + 1 }, (_, i) => round(from + i * size)) };
}

export function toCsv(entries) {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s)) s = "'" + s; // stops spreadsheets running a food name as a formula
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const head = ['date', 'meal', 'food', 'amount', 'source', ...KEYS];
  const rows = [...entries].sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at).map((e) => {
    const n = entryNutrients(e);
    return [e.date, e.meal, e.food.name, amountText(e), e.food.source, ...KEYS.map((k) => (k in n ? round(n[k]) : ''))];
  });
  return [head, ...rows].map((r) => r.map(cell).join(',')).join('\n') + '\n';
}

// ---- What fits: foods and meals you know, plus simple ones, that fit what's left of the day ----
// [exact USDA name, how many of its first serving]
export const SIMPLE = [
  ['Yogurt, Greek, nonfat milk, plain', 1], ['Cheese, cottage, low fat', 1], ['Egg, whole, boiled or poached', 2], ['Turkey, prepackaged or deli, luncheon meat', 4],
  ['Chicken breast, baked or broiled, skin not eaten, from pre-cooked', 1], ['Shrimp, steamed or boiled', 1], ['Fish, tilapia, baked or broiled', 1], ['Fish, salmon, baked or broiled', 1],
  ['Edamame, cooked', 1], ['Tofu, firm', 1], ['Nutritional drink or shake, high protein, ready-to-drink (general)', 1], ['Cheese, Mozzarella, part skim', 1], ['Milk, low fat (1%)', 1],
  ['Soup, lentil', 1], ['Apple, raw', 1], ['Banana, raw', 1], ['Orange, raw', 1], ['Strawberries, raw', 1], ['Blueberries, raw', 1], ['Hummus, plain', 1], ['Almonds (general)', 1],
  ['Sweet potato, baked, no added fat', 1],
];
export const leftover = (target, ...lists) => {
  const { sum } = totals(lists.flat());
  return { kcal: target.kcal - (sum.kcal || 0), protein: Math.max(0, (target.protein || 0) - (sum.protein || 0)) };
};
export function fitting({ entries = [], foods = [], meals = [], simple = [], meal, today, left }) {
  const out = [];
  const seen = new Set();
  // Close to your target there's nothing useful to suggest.
  if (!(left.kcal >= 50)) return out;
  const add = (row, items, known) => {
    const { sum, partial } = totals(items.map((i) => ({ ...i, meal: '' })));
    // A splash of milk or a spoon of mustard isn't an answer to "what can I eat".
    if (partial.has('kcal') || !(sum.kcal >= 40) || sum.kcal > left.kcal) return;
    const protein = sum.protein || 0;
    const lean = left.protein > 5 ? Math.min(1, (protein / sum.kcal) / (left.protein / left.kcal)) + Math.min(1, protein / Math.min(left.protein, 35)) : 0;
    out.push({ ...row, items, kcal: sum.kcal, protein, score: known + lean * 0.5 });
  };
  const past = usual(entries, meal, today, 200);
  past.forEach((e, i) => { seen.add(e.food.id); add({ entry: e }, [e], 0.9 * (1 - i / past.length)); });
  for (const m of meals) add({ meal: m }, m.items, 0.7);
  const one = (food, count = 1) => ({ food, unit: 0, qty: food.servings[0].label === 'g' ? 100 : count });
  for (const f of foods) if (!f.waiting && !seen.has(f.id) && (f.favorite || f.source.startsWith('My '))) { seen.add(f.id); add({ food: f }, [one(f)], f.favorite ? 0.6 : 0.4); }
  for (const [food, count] of simple) if (!seen.has(food.id)) add({ food }, [one(food, count)], 0);
  return out.sort((a, b) => b.score - a.score || a.kcal - b.kcal);
}

// ---- Eating out nearby: what to order for what's left of the day ----
const SHARE = { Breakfast: 25, Lunch: 30, Dinner: 35, Snacks: 10 };
const OVER_BY = { Breakfast: 11, Lunch: 15, Dinner: 24 };
const MACRO_KEYS = ['protein', 'carbs', 'fat'];
// Splits what's left between this meal and the ones still to come. A meal already logged, or whose time has passed, gets none.
export function mealAim(target, entries, meal, hour, plate = []) {
  const all = [...entries.map((e) => ({ ...e })), ...plate.map((i) => ({ ...i, meal }))];
  const { sum } = totals(all);
  const had = totals(all.filter((e) => e.meal === meal)).sum;
  const logged = new Set(entries.map((e) => e.meal));
  const later = MEALS.filter((m) => m !== meal && !logged.has(m) && (m === 'Snacks' || (hour < OVER_BY[m] && (meal === 'Snacks' || MEALS.indexOf(m) > MEALS.indexOf(meal)))));
  const share = SHARE[meal] / (SHARE[meal] + later.reduce((t, m) => t + SHARE[m], 0));
  const left = {};
  const aim = {};
  for (const k of ['kcal', ...MACRO_KEYS]) {
    if (!(target[k] > 0)) continue;
    left[k] = Math.max(0, target[k] - (sum[k] || 0));
    aim[k] = Math.max(0, Math.min(left[k], share * (left[k] + (had[k] || 0)) - (had[k] || 0)));
  }
  // Whether what you've had already covers this meal.
  return { left, aim, later, covered: had.kcal > 0 && aim.kcal < 100 };
}

const NOT_A_MEAL = /\b(sauces?|dressing|vinaigrette|ketchup|mustard|mayo(nnaise)?|dip|syrup|creamer|butter|packet|coke|cola|pepsi|sprite|fanta|dr\.? pepper|root beer|soda|lemonade|iced? tea|tea|coffee|latte|mocha|cappuccino|macchiato|americano|espresso|frappe|frappuccino|cold brew|juice|water|milk|shakes?|milkshake|smoothie|slush|slurpee|freeze|icee|refresher|beer|wine|margarita)\b/i;
const BY_THE_PIECE = /\b(tacos?|slices?|pizza|sliders?)\b/i;
// FatSecret files Costco's groceries under the same brand as its food court.
const FOOD_COURT = /pizza|hot dog|chicken bake|salad|sandwich|wrap|rotisserie|roast beef|brisket|turkey|bowl|calzone/i;
const bare = (name) => String(name).toLowerCase().replace(/\(.*?\)/g, '').split(/[^a-z0-9]+/).filter(Boolean);

// The best few orders at one place: a single item, two of a small one, or a pair. items: { name, per, kcal, protein, carbs, fat }.
export function orders(items, aim, cap, { count = 2, chain = '' } = {}) {
  if (!(aim.kcal >= 50)) return [];
  const menu = items.filter((i) => i.kcal >= 40 && i.kcal <= cap && !/^\d+(\.\d+)?\s?(g|ml|oz|fl oz)$/.test(i.per || '') && !NOT_A_MEAL.test(i.name) && (plain(chain) !== 'costco' || FOOD_COURT.test(i.name)));
  const rate = (parts) => {
    const n = Object.fromEntries(['kcal', ...MACRO_KEYS].map((k) => [k, parts.reduce((t, p) => t + (p[k] || 0), 0)]));
    if (n.kcal > cap || n.kcal < Math.min(aim.kcal * 0.4, 300)) return null;
    const over = (k) => (aim[k] > 0 ? Math.min(1, Math.max(0, n[k] - aim[k]) / aim[k]) : aim[k] === 0 && n[k] > 5 ? 1 : 0);
    const protein = aim.protein > 5 ? Math.min(1, n.protein / aim.protein) : 1;
    const score = protein * 0.45 + (1 - Math.min(1, Math.abs(n.kcal - aim.kcal) / aim.kcal)) * 0.3 + (1 - over('fat')) * 0.15 + (1 - over('carbs')) * 0.1;
    return { parts, ...n, score: score - (parts.length - 1) * 0.06 };
  };
  const found = [];
  const add = (parts) => { const r = rate(parts); if (r) found.push(r); };
  menu.forEach((a, i) => {
    add([a]);
    if (BY_THE_PIECE.test(a.name)) add([a, a]);
    const mine = bare(a.name);
    for (const b of menu.slice(i + 1)) {
      // The same dish in two sizes or versions isn't a pair.
      const its = bare(b.name);
      if (mine.every((w) => its.includes(w)) || its.every((w) => mine.includes(w))) continue;
      add(a.kcal >= b.kcal ? [a, b] : [b, a]);
    }
  });
  const picked = [];
  for (const r of found.sort((a, b) => b.score - a.score || a.parts.length - b.parts.length || a.kcal - b.kcal)) {
    if (picked.length >= count) break;
    if (!picked.some((p) => p.parts.some((x) => r.parts.includes(x)))) picked.push(r);
  }
  return picked;
}

// ---- Learning from corrections: what you change a guess to is where the next one starts ----
const words = (text) => String(text || '').toLowerCase().split(/[^a-z0-9%]+/).filter((w) => w && !['cooked', 'a', 'of', 'the', 'and', 'with'].includes(w)).map(stem).sort().join(' ');
const sameGuess = (l, kind, name) => l.kind === kind && l.name === words(name);
export const lessonFor = (lessons, kind, name) => lessons.find((l) => sameGuess(l, kind, name));
// How much to scale a guessed weight. One correction moves it halfway, three move it three quarters.
export function portionFactor(lessons, kind, name, foodId) {
  const own = lessonFor(lessons, kind, name);
  const logs = own?.logs.length ? own.logs : lessons.filter((l) => l.kind === kind && l.foodId === foodId).flatMap((l) => l.logs);
  const by = Math.exp(logs.reduce((a, b) => a + b, 0) / (logs.length + 1));
  return Math.abs(by - 1) < 0.04 ? 1 : Math.min(3, Math.max(1 / 3, by));
}
// A photo gives a weight, never a count. For foods counted in servings, start from the number you set last time.
export function usualCount(lessons, kind, name, foodId) {
  const own = lessonFor(lessons, kind, name);
  return own?.foodId === foodId ? own.amount : undefined;
}
// item is a logged guess: what was asked for, the weight first guessed, the weight shown, and what you ended up with.
export function learn(lessons, item) {
  const { estimate: kind, asked: name, grams, shown, exact, swapped, byWeight, food } = item;
  if (!kind || !words(name)) return lessons;
  const old = lessonFor(lessons, kind, name) || { kind, name: words(name), logs: [] };
  const final = itemGrams(item);
  const touched = Math.abs(final - shown) > 0.5;
  // Leaving a guess alone only counts once you've corrected that food before.
  const counts = byWeight && !exact && grams > 0 && final > 0 && (touched || old.logs.length > 0);
  const had = item.qty * (food.servings[item.unit]?.factor ?? 1) / food.servings[0].factor;
  const counted = kind === 'photo' && !byWeight && !exact && !food.waiting && had > 0 && Math.abs(had - shown) > 0.005;
  if (!counts && !counted && !swapped) return lessons;
  const logs = counts ? [...old.logs, Math.round(Math.max(-1.4, Math.min(1.4, Math.log(final / grams))) * 1000) / 1000].slice(-6) : old.logs;
  // FatSecret foods are kept by ID alone, like everywhere else.
  const pick = swapped ? { id: food.id, ...(isRemote(food) ? { typed: food.typed || name } : {}) } : old.pick;
  const { amount: was, last: before, ...rest } = old;
  const amount = counted ? Math.round(had * 100) / 100 : old.foodId === food.id ? was : undefined;
  const last = counts && touched ? [Math.round(grams), Math.round(final)] : before;
  return [{ ...rest, label: name, logs, foodId: food.id, ...(pick ? { pick } : {}), ...(amount ? { amount } : {}), ...(last ? { last } : {}) }, ...lessons.filter((l) => l !== old)].slice(0, 300);
}

// Swapping a food already in the diary teaches the pick, never the amount. Entries from before version 33 didn't keep
// the words the photo gave, so a plain food name stands in; a database name with commas would never match a photo.
export function learnSwap(lessons, entry, food) {
  const { typed, name } = entry.food;
  const asked = entry.asked || typed || (name.includes(',') || name.includes(' · ') ? '' : name);
  if (!entry.estimate || !asked || entry.food.id === food.id) return lessons;
  return learn(lessons, { estimate: entry.estimate, asked, byWeight: true, swapped: true, food, unit: 0, qty: 1 });
}

// A deleted food is no longer picked for you. What was learned about weights stays: that's about the photo, not the food.
export function withoutFood(lessons, id) {
  return lessons.flatMap((l) => {
    if (l.foodId !== id && l.pick?.id !== id) return [l];
    const { pick, amount, foodId, ...rest } = l;
    const kept = { ...rest, foodId: foodId === id ? '' : foodId, ...(pick && pick.id !== id ? { pick } : {}), ...(amount && foodId !== id ? { amount } : {}) };
    return kept.logs.length || kept.pick || kept.amount ? [kept] : [];
  });
}

// A label's calories should be close to what its protein, carbs and fat add up to.
export function labelDoubt({ kcal, protein, carbs, fat, fiber = 0 }) {
  if ([kcal, protein, carbs, fat].some((v) => v === undefined)) return false;
  const low = protein * 4 + Math.max(0, carbs - fiber) * 4 + fat * 9;
  const high = protein * 4 + carbs * 4 + fat * 9;
  return kcal < low * 0.8 - 15 || kcal > high * 1.2 + 15;
}
