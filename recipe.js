// Reads ingredient lines with plain rules, for when Google's models are busy. Weights come from USDA's own
// portion sizes wherever they exist; anything looser is marked rough.
import { gramUnit, matchIngredient } from './diary.js';

const NUM = String.raw`(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)`;
const UNITS = [
  ['g', 'g|grams?|gr', 1], ['kg', 'kgs?|kilograms?|kilos?', 1000], ['oz', 'oz|ounces?', 28.3495], ['lb', 'lbs?|pounds?', 453.592],
  ['tsp', 'tsps?|teaspoons?|t', 1], ['tbsp', 'tbsps?|tbs|tablespoons?|T', 3], ['floz', String.raw`fl\.? ?oz|fluid ounces?`, 6], ['cup', 'cups?|c', 48],
  ['ml', 'mls?|millilit(?:er|re)s?', 0.20288], ['l', 'l|lit(?:er|re)s?', 202.88], ['pint', 'pints?|pt', 96], ['quart', 'quarts?|qt', 192],
];
const WEIGHTS = new Set(['g', 'kg', 'oz', 'lb']);
const PIECES = 'cloves?|sticks?|stalks?|ribs?|slices?|cans?|jars?|packages?|packets?|pkgs?|bunch(?:es)?|heads?|sprigs?|pinch(?:es)?|dash(?:es)?|leaves|leaf|strips?|cubes?|fillets?|pieces?|ears?|handfuls?';
const unitOf = (word) => UNITS.find(([key, pattern]) => new RegExp(`^(?:${pattern})$`, key === 'tsp' || key === 'tbsp' ? '' : 'i').test(word)) || UNITS.find(([, pattern]) => new RegExp(`^(?:${pattern})$`, 'i').test(word));

const toNumber = (text) => {
  const [a, b] = text.trim().split(/\s+/);
  const one = (x) => { const [n, over] = x.split('/').map(Number); return over ? n / over : n; };
  return b ? one(a) + one(b) : one(a);
};
const tidy = (line) => String(line).replace(/[½⅓⅔¼¾⅕⅛⅜⅝⅞⅙]/g, (f) => ` ${{ '½': '1/2', '⅓': '1/3', '⅔': '2/3', '¼': '1/4', '¾': '3/4', '⅕': '1/5', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8', '⅙': '1/6' }[f]}`)
  .replace(/⁄/g, '/').replace(/[–—]/g, '-').replace(/^[\s•*▢☐\-–]+/, '').replace(/\s+/g, ' ').trim();

// "2 1/2 cups flour, sifted" becomes { n: 2.5, unit: 'cup', rest: 'flour, sifted' }.
export function readAmount(line) {
  let text = tidy(line).replace(/^(?:about|approximately|roughly|a heaping|heaping|scant)\s+/i, '').replace(/^an?\s+(?=\w)/i, '1 ').replace(/^half an?\s+/i, '1/2 ');
  const range = new RegExp(`^(${NUM})(?:\\s*(?:-|to|or)\\s*(${NUM}))?\\s*`, 'i').exec(text);
  if (!range) return { n: null, rest: text };
  const n = range[2] ? (toNumber(range[1]) + toNumber(range[2])) / 2 : toNumber(range[1]);
  text = text.slice(range[0].length);
  // A weight in brackets or after the count beats counting: "1 (14 oz) can", "2 chicken breasts (about 1 lb)".
  const inside = new RegExp(`\\(?(?:about |approx\\.? |around )?(${NUM})(?:\\s*-\\s*(${NUM}))?[\\s-]*(oz|ounces?|lbs?|pounds?|g|grams?|kg)\\b\\.?(?: each)?\\)?`, 'i').exec(text);
  const first = /^([a-z.]+(?: ?oz| ounces?)?)\.?(?=\s|$|\()/i.exec(text);
  let unit = first && unitOf(first[1].replace(/\.$/, ''));
  if (!unit && first && /^fl/i.test(first[1])) unit = UNITS.find(([k]) => k === 'floz');
  if (unit) return { n, unit: unit[0], rest: text.slice(first[0].length).replace(/^\.?\s*(?:of\s+)?/, '') };
  if (inside) {
    const each = inside.index === 0 || /each/i.test(inside[0]);
    const weight = inside[2] ? (toNumber(inside[1]) + toNumber(inside[2])) / 2 : toNumber(inside[1]);
    return { n: weight * (each ? n : 1), unit: unitOf(inside[3])[0], rest: (text.slice(0, inside.index) + text.slice(inside.index + inside[0].length)).replace(new RegExp(`^\\s*(?:${PIECES})\\b\\s*(?:of\\s+)?`, 'i'), '').trim() };
  }
  const sized = /^(extra[- ]large|large|medium|small)\s+/i.exec(text);
  if (sized) text = text.slice(sized[0].length);
  const piece = new RegExp(`^(${PIECES})\\b\\s*(?:of\\s+)?`, 'i').exec(text);
  return { n, piece: piece?.[1].toLowerCase(), size: sized?.[1].toLowerCase(), rest: piece ? text.slice(piece[0].length) : text };
}

// Everyday recipe words, and the exact food each one means here. Raw and dry foods are used because recipes list them that way.
const KNOWN = [
  [/\b(scallions?|green onions?|spring onions?)\b/, 'Onions, green, raw'], [/\bgarlic powder\b/, 'Garlic powder'], [/\bonion powder\b/, 'Onion powder'], [/\bgarlic\b(?! salt)/, 'Garlic, raw'],
  [/\bshallots?\b/, 'Shallots, raw'], [/\bonions?\b/, 'Onions, raw'], [/\bjalape[nñ]os?\b/, 'Peppers, jalapenos'], [/\b(red|green|yellow|orange)? ?bell peppers?\b|\bcapsicum/, 'Peppers, sweet, red, raw'],
  [/\b(red pepper|chil[ei]) flakes|crushed red pepper|cayenne/, 'Cayenne pepper'], [/\bwhite pepper\b/, 'White pepper'], [/\b(black pepper|peppercorns?)\b|^pepper$/, 'Black pepper'],
  [/^(?:kosher |sea |table |fine |coarse |flaky )*salt\b/, 'Salt'], [/\b(vegetable|neutral|cooking|frying) oil\b|^oil$/, 'Vegetable oil'], [/\bolive oil\b/, 'Olive oil'], [/\bsesame oil\b/, 'Sesame oil'],
  [/\b(soy sauce|tamari|shoyu)\b/, 'Soy sauce'], [/\bbrown sugar\b/, 'Sugar, brown'], [/\b(powdered|confectioners?'?s?|icing) sugar\b/, "Sugar, white, confectioner's, powdered"], [/^(?:white |granulated |caster |cane )*sugar$/, 'Sugar'],
  [/\b(balsamic) vinegar\b/, 'Balsamic vinegar'], [/\b(apple )?cider vinegar\b/, 'Cider vinegar'], [/\bred wine vinegar\b/, 'Red wine vinegar'], [/\bvinegar\b/, 'Vinegar'],
  [/\blime juice\b|juice of .*\blimes?\b/, 'Lime juice, 100%, freshly squeezed'], [/\blemon juice\b|juice of .*\blemons?\b/, 'Lemon juice, 100%, freshly squeezed'], [/\blimes?( wedges?| slices?)?$/, 'Lime, raw'], [/\blemons?( wedges?| slices?)?$/, 'Lemon, raw'], [/\borange juice\b/, 'Orange juice, 100%,  freshly squeezed'],
  [/\bbread flour\b/, 'Bread flour'], [/\bwhole wheat flour\b/, 'Whole wheat flour'], [/\brice flour\b/, 'Rice flour'], [/^(?:all[- ]purpose |plain |white )*flour$/, 'All-purpose flour'], [/\bcorn ?starch\b/, 'Cornstarch'],
  [/\b(chicken) (broth|stock)\b/, 'Chicken broth'], [/\b(beef) (broth|stock)\b/, 'Beef broth'], [/\b(vegetable|veggie) (broth|stock)\b/, 'Vegetable broth'],
  [/\b(heavy|whipping|double)( whipping)? cream\b/, 'Cream, heavy'], [/\bhalf[- ](and|&)[- ]half\b/, 'Cream, half and half'], [/^(?:unsalted |salted )*butter$/, 'Butter'], [/\begg whites?\b/, 'Egg white, raw'], [/\begg yolks?\b/, 'Egg, yolk only, raw'], [/^eggs?$/, 'Egg, whole, raw'],
  [/\bparmesan|parmigiano/, 'Cheese, Parmesan, hard'], [/\bcheddar\b/, 'Cheese, Cheddar'], [/\bmozzarella\b/, 'Cheese, Mozzarella'], [/\bfeta\b/, 'Cheese, Feta'], [/\bgreek yogh?urt\b/, 'Yogurt, Greek, whole milk, plain'],
  [/\bground ginger\b|\bginger powder\b/, 'Ginger, ground'], [/\bginger\b/, 'Ginger root, raw'], [/\btomato paste\b/, 'Tomato paste'], [/\btomato sauce\b/, 'Tomato sauce, canned'], [/\b(diced|crushed|canned|whole peeled|fire[- ]roasted) tomatoes\b/, 'Tomatoes, canned, cooked'], [/\btomato(es)?\b/, 'Tomatoes, raw'],
  [/\bcoconut milk\b/, 'Coconut milk, used in cooking'], [/\btofu\b/, 'Tofu, firm'], [/\bcilantro\b|\bfresh coriander\b/, 'Cilantro, raw'], [/\bcumin\b/, 'Cumin'], [/\bcoriander\b/, 'Coriander seed'],
  [/\bcooked (white |jasmine |basmati )?rice\b/, 'Rice, white, cooked, unspecified fat'], [/\bcooked brown rice\b/, 'Rice, brown, cooked, unspecified fat'], [/\bbrown rice\b/, 'Brown rice, long grain, dry'], [/\b(white |jasmine |basmati |long[- ]grain )*rice\b(?! (vinegar|wine|noodles?|paper))/, 'White rice, long grain, dry'],
  [/\brice noodles?\b/, 'Rice noodles, dry'], [/\begg noodles?\b/, 'Egg noodles, dry'], [/\b(spaghetti|linguine|fettuccine|penne|rigatoni|macaroni|pasta|farfalle|rotini|ziti|orzo)\b(?! sauce)/, 'Pasta, dry'], [/\bquinoa\b/, 'Quinoa, dry'], [/\b(rolled|old[- ]fashioned) oats\b/, 'Rolled oats, dry'],
  [/\bground (beef|chuck)\b.*\b9[0-9]\b|\blean ground beef\b/, 'Ground beef 90% lean, raw weight'], [/\bground (beef|chuck)\b|\bbeef mince\b|\bminced beef\b/, 'Ground beef 80% lean, raw weight'], [/\bground turkey\b/, 'Ground turkey 93% lean, raw weight'], [/\bground chicken\b/, 'Ground chicken, raw weight'], [/\bground pork\b/, 'Ground pork, raw weight'], [/\bground lamb\b/, 'Ground lamb, raw weight'],
  [/\bchicken thighs?\b/, 'Chicken thigh'], [/\bchicken (breasts?|cutlets?|tenders?|tenderloins?)\b/, 'Chicken breast'], [/\bchicken (drumsticks?|legs?)\b/, 'Chicken drumstick'], [/\bchicken wings?\b/, 'Chicken wing with skin, raw weight'], [/\bwhole chicken\b/, 'Whole chicken with skin, raw weight'],
  [/\bturkey breasts?\b/, 'Turkey breast, skinless, raw weight'], [/\bflank steaks?\b/, 'Flank steak, raw weight'], [/\bsirloin\b/, 'Sirloin steak, raw weight'], [/\b(strip steaks?|new york strip)\b/, 'New York strip steak, raw weight'], [/\bbrisket\b/, 'Brisket, raw weight'], [/\bchuck roast\b/, 'Chuck roast, raw weight'], [/\bstew(ing)? (meat|beef)\b|\bbeef stew meat\b/, 'Beef stew meat, raw weight'], [/\bshort ribs?\b/, 'Beef short ribs, boneless, raw weight'],
  [/\bpork (shoulder|butt)\b/, 'Pork shoulder, raw weight'], [/\bpork tenderloins?\b/, 'Pork tenderloin, raw weight'], [/\bpork chops?\b/, 'Pork chop, boneless, raw weight'], [/\bpork belly\b/, 'Pork belly, raw weight'], [/\bspare ?ribs?\b/, 'Pork spareribs, raw weight'], [/\bitalian sausages?\b/, 'Italian sausage, raw weight'], [/\bbacon\b/, 'Bacon, raw weight'],
  [/\b(ahi|yellowfin)\b|\btuna steaks?\b/, 'Ahi tuna, raw weight'], [/\b(scallops)\b/, 'Scallops, raw weight'], [/\b(shrimp|prawns?)\b/, 'Shrimp, raw weight'], [/\bsalmon\b/, 'Salmon, Atlantic, farmed, raw weight'], [/\bcod\b/, 'Cod, raw weight'], [/\btilapia\b/, 'Tilapia, raw weight'], [/\bhalibut\b/, 'Halibut, raw weight'],
];
const SKINNED = new Set(['Chicken thigh', 'Chicken breast', 'Chicken drumstick']);
const MEATS = /raw weight$|^Tofu/;
const PREP = /\b(fresh(ly)?|finely|roughly|coarsely|thinly|chopped|minced|diced|sliced|grated|shredded|peeled|seeded|cored|boneless|skinless|skin-on|bone-in|trimmed|ripe|packed|loosely|lightly|organic|extra[- ]virgin|unsalted|salted|low[- ]sodium|reduced[- ]sodium|divided|softened|melted|cold|warm|hot|toasted|crushed|rinsed|drained|halved|quartered|cubed|julienned|zested|juiced|large|medium|small|good quality|store-bought|homemade|optional|plus more.*|for (serving|garnish|frying|the .*)|to taste|as needed)\b/g;
// Falling back to the last word is only safe where the kind doesn't change the calories much.
const KINDS = /^(flour|milk|butter|oil|powder|cheese|sauce|seeds?|bread|cream|sugar|paste|mix|juice|chips?|seasoning|noodles?|beans?|syrup|vinegar|wine|meat|steak|dressing|spread|extract)$/;

const label = (s) => s.toLowerCase().replace(/ \(general\)$/, '');
export function findFood(pool, rest) {
  const lower = rest.toLowerCase();
  const main = lower.replace(/\([^)]*\)/g, ' ').split(/,| plus | such as /)[0].split(/ or (?!half)/)[0];
  const bare = main.replace(PREP, ' ').replace(/[^a-z0-9%'& -]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const text of [main.trim(), bare, lower]) {
    const hit = KNOWN.find(([pattern]) => pattern.test(text));
    if (!hit) continue;
    const want = SKINNED.has(hit[1]) ? `${hit[1]}${/skin-on|with skin|bone-in/.test(lower) ? ' with skin' : ', skinless'}, raw weight` : hit[1];
    const food = pool.find((f) => label(f.name) === want.toLowerCase());
    if (food) return food;
  }
  const words = bare.split(' ').filter(Boolean);
  // A quick spray adds almost nothing, and no USDA figure fits it.
  if (!words.length || /cooking spray|nonstick spray/.test(lower)) return null;
  const tries = [`${bare}, raw`, bare, words.slice(-2).join(' ')];
  if (words.length > 1 && !KINDS.test(words.at(-1))) tries.push(words.at(-1));
  return matchIngredient(pool, tries);
}

const portionsOf = (food) => {
  const g = gramUnit(food);
  return g < 0 ? [] : food.servings.map((s) => ({ label: s.label.toLowerCase(), grams: s.factor / food.servings[g].factor })).filter((s) => s.label !== 'g' && s.label !== 'oz');
};
const VOLUME = /^(\d+\/\d+|[\d.]+) (tsp|teaspoon|tbsp|tablespoon|cup|fl oz)\b/;
export function gramsFor(food, { n, unit, piece, size }) {
  if (n === null) return { grams: 0 };
  if (WEIGHTS.has(unit)) return { grams: n * UNITS.find(([k]) => k === unit)[2] };
  const portions = portionsOf(food);
  if (unit) {
    const spoons = n * UNITS.find(([k]) => k === unit)[2];
    const sizes = portions.map((p) => ({ m: VOLUME.exec(p.label), p })).filter((x) => x.m).map(({ m, p }) => {
      const kind = { teaspoon: 'tsp', tablespoon: 'tbsp', 'fl oz': 'floz' }[m[2]] || m[2];
      return { kind, per: p.grams / (toNumber(m[1]) * UNITS.find(([k]) => k === kind)[2]) };
    });
    const best = sizes.find((x) => x.kind === unit) || sizes[0];
    return best ? { grams: spoons * best.per } : { grams: spoons * 4.93, rough: true };
  }
  const root = (piece || '').replace(/(ches|shes)$/, (x) => x.slice(0, -2)).replace(/leaves$/, 'leaf').replace(/s$/, '');
  if (/^(pinch|dash)$/.test(root)) return { grams: n * (portions.find((p) => p.label.includes('dash'))?.grams ?? 0.3) };
  const named = root && portions.find((p) => new RegExp(`\\b${root}`).test(p.label));
  if (named) return { grams: n * named.grams };
  // A US stick of butter is always 4 oz.
  if (root === 'stick' && /butter|margarine/i.test(food.name)) return { grams: n * 113.4 };
  if (/^(can|jar)$/.test(root)) return { grams: n * 400, rough: true };
  if (root && !/^(piece|fillet)$/.test(root)) return { grams: 0, rough: true };
  const whole = portions.filter((p) => !VOLUME.test(p.label) && !/slice|ring|strip|stick|wedge|package|bag|oz|drop|sprig|guideline|pat|packet|container|piece\//.test(p.label));
  const pick = whole.find((p) => p.label.includes((size || 'medium').replace(/extra[- ]/, ''))) || whole.find((p) => /regular|whole/.test(p.label)) || whole[0];
  return pick ? { grams: n * pick.grams, rough: !size && whole.length > 1 } : { grams: 0, rough: true };
}

const HEADING = /^(ingredients?|directions?|instructions?|method|steps?|preparation|notes?|nutrition.*)\s*:?$/i;
// Splits pasted text into its ingredient lines and its steps.
export function splitText(text) {
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const start = lines.findIndex((l) => /^ingredients?\b/i.test(l) && l.length < 40);
  const after = start >= 0 ? lines.slice(start + 1) : lines;
  const stop = after.findIndex((l) => HEADING.test(l) && !/^ingredients?/i.test(l));
  const body = stop >= 0 ? after.slice(0, stop) : after;
  const list = start >= 0 && stop >= 0 ? body : body.filter((l) => /:$/.test(l) || (readAmount(l).n !== null && l.length < 110 && !/^\d+[.)]\s/.test(l)));
  const title = lines[0] && !HEADING.test(lines[0]) && readAmount(lines[0]).n === null && lines[0].length < 90 ? lines[0] : '';
  return { title, lines: list, steps: (stop >= 0 ? after.slice(stop + 1) : lines.filter((l) => !list.includes(l))).join('\n'), makes: /\b(?:serves|servings?|makes|yields?)\b\D{0,12}(\d+)|(\d+)\s+servings?/i.exec(text)?.slice(1).find(Boolean) };
}

// Turns a recipe's lines into the same shape the model gives, with the foods already matched.
export function readRecipe(pool, { title, lines, steps = '', makes }) {
  let section = '';
  const items = [];
  // "Green onions, sesame seeds, and lime wedges" with no amounts is three foods; so is "salt and pepper".
  const apart = (line) => {
    const plain = line.replace(/\([^()]*(?:\([^()]*\))?[^()]*\)/g, ' ').replace(/,?\s*(to taste|for (serving|garnish).*|optional)\s*$/i, '').trim();
    if (readAmount(plain).n !== null || /:$/.test(plain) || !/ and |&/.test(plain) || plain.length > 90) return [line];
    const parts = plain.split(/\s*(?:,\s*(?:and\s+)?|\s+and\s+|\s*&\s*)/).map((x) => x.trim()).filter(Boolean);
    return parts.length > 1 && parts.every((x) => x.split(' ').length <= 4 && findFood(pool, x)) ? parts : [line];
  };
  for (const raw of lines.flatMap((l) => apart(tidy(l)))) {
    const line = raw;
    if (/:$/.test(line) && !/\d/.test(line)) { section = line.toLowerCase(); continue; }
    if (!line || /^(?:[\d\s\/.-]+)?(?:cups?|tbsp|tablespoons?|tsp|teaspoons?|ml|quarts?)?\s*(?:cold |warm |hot |boiling |ice )*(?:water|ice)\b(?!\s*chestnut)/i.test(line)) continue;
    const amount = readAmount(line);
    const food = findFood(pool, amount.rest);
    const { grams, rough } = food ? gramsFor(food, amount) : { grams: WEIGHTS.has(amount.unit) ? gramsFor(null, amount).grams : 0 };
    items.push({ line, food, name: amount.rest.split(',')[0].replace(/\([^)]*\)/g, '').trim() || line, grams: Math.round(grams * 10) / 10, rough: !!rough || (!!food && !(grams > 0)), marinade: /marinade|brine/.test(section) });
  }
  // The marinade is whatever is mixed up to the point where the steps say to marinate.
  const meats = items.filter((i) => i.food && MEATS.test(i.food.name));
  const sentences = steps.split(/(?<=[.!?])\s+|\n+/);
  const at = sentences.findIndex((s) => /marinat|marinade/i.test(s) && !/while|preheat/i.test(s));
  const soaking = at >= 0 || items.some((i) => i.marinade);
  if (at >= 0 && !items.some((i) => i.marinade)) {
    const before = sentences.slice(0, at + 1).join(' ').toLowerCase();
    for (const i of items) {
      const words = i.name.toLowerCase().replace(PREP, ' ').split(/[^a-z]+/).filter((w) => w.length > 2 && !/^(ground|white|black|brown|green|red|dried|with|and)$/.test(w));
      if (!meats.includes(i) && words.length && words.some((w) => before.includes(w.replace(/s$/, '')))) i.marinade = true;
    }
  }
  const kept = /(boil|simmer|reduce|pour|add|reserve[d]?|brush|baste)\b[^.]{0,60}\bmarinade/i.test(sentences.slice(Math.max(0, at + 1)).join(' ')) && !/discard/i.test(steps);
  return { title: title || 'Imported recipe', servings: Number(/\d+/.exec(String(makes ?? ''))?.[0]) || 4, items, meat: soaking ? Math.round(meats.reduce((t, i) => t + i.grams, 0)) : 0, marinadeUsed: !soaking ? 'none' : kept ? 'all' : 'drained' };
}

// ---- "Two eggs, toast with butter and a latte" ----
const COUNTS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, dozen: 12, 'a couple of': 2, 'a couple': 2, 'half a dozen': 6, 'a few': 3 };
const COUNT = new RegExp(`^(?:about |around |roughly )?(${Object.keys(COUNTS).sort((x, y) => y.length - x.length).join('|')})\\s+(?!half\\b)`, 'i');
// Foods whose own name holds "and" or "with".
const WHOLE = /\b(?:mac(?:aroni)? (?:and|&|n) cheese|peanut butter (?:and|&) jelly|pb ?(?:and|&) ?j|half (?:and|&) half|fish (?:and|&) chips|(?:biscuits|biscuit) (?:and|&) gravy|rice (?:and|&) beans|cookies (?:and|&) cream|\w+(?: \w+)? (?:and|&) \w+(?: \w+)?(?= (?:sandwich|burrito|bowl|wrap|omelette?|soup|salad|pizza|tacos?|quesadilla|sub|bagel|muffin|curry|casserole)\b))/gi;
// Everyday words, in the words USDA's list uses.
const EVERYDAY = [[/^(?:white )?toast$/, 'bread white toasted'], [/^(?:whole )?wheat toast$/, 'bread whole wheat toasted'], [/^black coffee$|^coffee$/, 'coffee brewed'], [/^(?:coke|pepsi|cola)$/, 'soft drink cola'], [/^diet (?:coke|pepsi|cola)$/, 'soft drink cola diet'], [/^mac(?:aroni)? (?:and|&|n) cheese$/, 'macaroni noodles with cheese'], [/^pb ?(?:and|&) ?j(?: sandwich)?$/, 'peanut butter and jelly sandwich'], [/^chips$/, 'potato chips']];
export function splitMeal(text) {
  const held = [];
  const safe = String(text).replace(/[“”"]/g, '').replace(WHOLE, (x) => { held.push(x); return `~${held.length - 1}~`; });
  return safe.split(/[,;\n]+|\s+(?:and|with|plus)\s+|\s*[&+]\s*|(?<!\d)\.\s+/i).map((part) => {
    const said = part.replace(/~(\d+)~/g, (_, i) => held[i]).replace(/^\s*(?:and|with|plus|then|also)\s+/i, '')
      .replace(/^\s*(?:(?:for (?:breakfast|lunch|dinner|a snack))[,:]?\s+)?(?:i|we)?\s*(?:just |also )?(?:had|ate|drank|have|having|got)\s+/i, '').replace(/\s+(?:for (?:breakfast|lunch|dinner)|this morning|today|tonight)\.?$/i, '').replace(/[.!\s]+$/, '').trim();
    const counted = said.replace(/^half (?:of )?an?\s+/i, '1/2 ').replace(COUNT, (_, w) => `${COUNTS[w.toLowerCase()]} `).replace(/^some\s+/i, '');
    // "A bowl of" says how many, but not how much.
    const line = counted.replace(/^(\d+\s+)(?:big |large |small )?(?:bowl|plate|glass|mug|serving|order|side|piece|bag|bottle|can|box|pack|packet)s? of\s+/i, '$1');
    const amount = readAmount(line);
    const name = amount.rest.replace(/\([^)]*\)/g, ' ').replace(/^of\s+/i, '').replace(/\s+/g, ' ').trim();
    return { said, name: EVERYDAY.find(([pattern]) => pattern.test(name.toLowerCase()))?.[1] || name, amount, vague: amount.n === null || line !== counted };
  }).filter((x) => /[a-z]{2}/i.test(x.name)).slice(0, 12);
}
// Worth offering to read as a meal, rather than only searching for one food.
export const soundsLikeMeal = (text) => { const parts = splitMeal(text); return parts.length > 1 || (parts[0]?.amount.n !== null && parts.length === 1 && text.trim().split(/\s+/).length > 2 && !/%/.test(text)); };
