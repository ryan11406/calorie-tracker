// Diary arithmetic, shared by the app and its tests. A nutrient that isn't known is left out, never zero.
export const NUTRIENTS = [
  ['kcal', 'Calories', ''], ['protein', 'Protein', 'g'], ['carbs', 'Carbs', 'g'], ['fat', 'Fat', 'g'],
  ['fiber', 'Fiber', 'g'], ['sugar', 'Sugar', 'g'], ['satfat', 'Saturated fat', 'g'], ['sodium', 'Sodium', 'mg'],
  ['potassium', 'Potassium', 'mg'], ['calcium', 'Calcium', 'mg'], ['iron', 'Iron', 'mg'], ['vitaminD', 'Vitamin D', 'mcg'],
  ['caffeine', 'Caffeine', 'mg'], ['water', 'Water', 'fl oz'],
];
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
  return { ...food, servings: [...food.servings, { label: 'g', factor: per }, { label: 'oz', factor: per * OUNCE }] };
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

export function makeEntry(food, unit, qty, date, meal, id = crypto.randomUUID(), at = Date.now()) {
  const { id: foodId, name, source, nutrients, servings } = food;
  return { id, at, date, meal, qty, unit, food: { id: foodId, name, source, nutrients, servings } };
}
export const entryNutrients = (e) => scale(e.food.nutrients, e.qty * e.food.servings[e.unit].factor);
export function amountText(e) {
  const { label } = e.food.servings[e.unit];
  if (/^(g|oz|fl oz)$/.test(label)) return `${round(e.qty)} ${label}`;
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
export function recents(entries, limit = 30) {
  const seen = new Map();
  for (const e of [...entries].sort((a, b) => b.at - a.at)) if (e.meal !== 'Water' && !seen.has(e.food.id)) seen.set(e.food.id, e);
  return [...seen.values()].slice(0, limit);
}

export const copyEntries = (entries, date, meal) => entries.map((e, i) => ({ ...e, id: crypto.randomUUID(), at: Date.now() + i, date, meal: meal || e.meal }));

// A recipe lists a nutrient only when every ingredient does.
export function recipeFood(id, name, items, portions, cookedGrams) {
  const parts = items.map(itemGrams);
  const total = cookedGrams > 0 ? cookedGrams : parts.every((g) => g !== undefined) ? parts.reduce((a, b) => a + b, 0) : 0;
  const nutrients = {};
  for (const k of KEYS) {
    const values = items.map((i) => entryNutrients(i)[k]);
    if (values.length && values.every((v) => v !== undefined)) nutrients[k] = values.reduce((a, b) => a + b, 0) / portions;
  }
  return withGrams({ id, name, source: 'My recipe', nutrients, servings: [{ label: 'serving', factor: 1 }] }, total / portions);
}

const stem = (w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
export function search(foods, query, limit = 30) {
  const split = (text) => text.toLowerCase().split(/[^a-z0-9%]+/).filter(Boolean).map(stem);
  const words = split(query);
  if (!words.length) return [];
  const hits = [];
  for (const food of foods) {
    const parts = split(food.name.replace(' (general)', ''));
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
    hits.push([score + parts.length, food]);
  }
  return hits.sort((a, b) => a[0] - b[0] || a[1].name.length - b[1].name.length).slice(0, limit).map(([, f]) => f);
}

export const ACTIVITY = [[1.2, 'Mostly sitting'], [1.375, 'Lightly active (1–3 workouts a week)'], [1.55, 'Active (3–5 workouts a week)'], [1.725, 'Very active (6–7 workouts a week)']];

// Starting targets from the Mifflin-St Jeor estimate. Never below the floor, never faster than 1% a week.
export function targets({ sex, age, heightIn, weightLb, activity, rate }) {
  const male = sex === 'male';
  const kg = weightLb * 0.45359237;
  const cm = heightIn * 2.54;
  if (!(age >= 18 && age <= 100 && kg >= 30 && kg <= 320 && cm >= 120 && cm <= 230)) return null;
  const burn = (10 * kg + 6.25 * cm - 5 * age + (male ? 5 : -161)) * activity;
  const underweight = kg / (cm / 100) ** 2 < 18.5;
  const pace = underweight ? 0 : Math.min(Math.max(rate, 0), 1);
  const floor = male ? 1500 : 1200;
  const wanted = burn - (weightLb * (pace / 100) * 3500) / 7;
  const kcal = Math.round(Math.max(floor, wanted) / 10) * 10;
  const protein = Math.round(1.6 * kg);
  const fat = Math.round((kcal * 0.3) / 9);
  return {
    kcal, protein, fat, carbs: Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4)),
    fiber: Math.round((kcal / 1000) * 14), sodium: 2300, water: 64,
    burn: Math.round(burn), floored: wanted < floor, underweight,
  };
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
