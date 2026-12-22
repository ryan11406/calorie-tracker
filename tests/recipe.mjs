import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fromGeneric } from '../diary.js';
import { findFood, gramsFor, readAmount, readRecipe, soundsLikeMeal, splitMeal, splitText } from '../recipe.js';

const pool = JSON.parse(readFileSync(new URL('../data/generic.json', import.meta.url))).map(fromGeneric);
const read = (line) => { const a = readAmount(line); const f = findFood(pool, a.rest); return f ? [f.name, Math.round(gramsFor(f, a).grams * 10) / 10] : null; };

test('ingredient lines become foods with USDA weights', () => {
  for (const [line, name, grams] of [
    ['2 lb boneless, skinless chicken thighs', 'Chicken thigh, skinless, raw weight', 907.2],
    ['1/2 cup extra-virgin olive oil', 'Olive oil', 112],
    ['¼ cup low-sodium soy sauce', 'Soy sauce', 64],
    ['2 tablespoons honey', 'Honey', 40],
    ['3 cloves garlic, minced', 'Garlic, raw', 9],
    ['3 garlic cloves, minced', 'Garlic, raw', 9],
    ['1 1/2 tsp kosher salt', 'Salt', 9],
    ['1 tsp ground cumin', 'Cumin', 2.1],
    ['2 large eggs', 'Egg, whole, raw', 100],
    ['1½ cups long-grain white rice', 'White rice, long grain, dry', 277.5],
    ['3 cups cooked rice', 'Rice, white, cooked, unspecified fat', 489],
    ['1 (14.5 oz) can diced tomatoes, drained', 'Tomatoes, canned, cooked', 411.1],
    ['2 chicken breasts (about 1 lb)', 'Chicken breast, skinless, raw weight', 453.6],
    ['1 stick unsalted butter', 'Butter (general)', 113.4],
    ['1 tbsp oil', 'Vegetable oil (general)', 14],
    ['500g beef mince', 'Ground beef 80% lean, raw weight', 500],
    ['1 red bell pepper, diced', 'Peppers, sweet, red, raw', 120],
    ['1 1/2 pounds flank steak', 'Flank steak, raw weight', 680],
    ['4 (6-ounce) salmon fillets', 'Salmon, Atlantic, farmed, raw weight', 680],
    ['1 28-oz can crushed tomatoes', 'Tomatoes, canned, cooked', 794],
    ['8 ounces spaghetti', 'Pasta, dry', 226.8],
    ['2-3 tbsp olive oil', 'Olive oil', 35],
    ['1 cup shredded cheddar cheese', 'Cheese, Cheddar', null],
    ['1 medium yellow onion, diced', 'Onions, raw', 148],
    ['Juice of 2 limes', 'Lime juice, 100%, freshly squeezed', 0],
    ['1 pound ground beef', 'Ground beef 80% lean, raw weight', 453.6],
    ['salt and pepper, to taste', 'Salt', 0],
  ]) {
    const got = read(line);
    assert.ok(got, line);
    assert.equal(got[0], name, line);
    if (grams !== null) assert.ok(Math.abs(got[1] - grams) <= Math.max(1, grams * 0.03), `${line}: ${got[1]} vs ${grams}`);
  }
});

test('it refuses rather than swapping in a different kind of food', () => {
  for (const line of ['1 cup almond flour', '1 scoop protein powder', '2 tbsp zzqx sauce', 'Cooking spray', '1 cup panko breadcrumbs']) assert.equal(read(line), null, line);
});

const TEXT = `Soy lime chicken
Serves 4

Ingredients
2 lb boneless skinless chicken thighs
1/2 cup olive oil
1/4 cup soy sauce
2 tbsp honey
1 cup water
2 cups white rice
1/4 cup chopped cilantro

Instructions
1. Whisk the olive oil, soy sauce and honey in a bowl.
2. Add the chicken and marinate for 2 hours.
3. Discard the marinade and grill the chicken for 12 minutes. Serve over rice with cilantro.`;

test('pasted recipes are split up, and the marinade is spotted from the steps', () => {
  const r = readRecipe(pool, splitText(TEXT));
  assert.equal(r.title, 'Soy lime chicken');
  assert.equal(r.servings, 4);
  assert.deepEqual(r.items.filter((i) => i.marinade).map((i) => i.food.name), ['Olive oil', 'Soy sauce', 'Honey']);
  assert.deepEqual(r.items.filter((i) => !i.marinade).map((i) => i.food.name), ['Chicken thigh, skinless, raw weight', 'White rice, long grain, dry', 'Cilantro, raw']);
  assert.equal(r.meat, 907);
  assert.equal(r.marinadeUsed, 'drained');
});

test('headings mark a marinade, and one that is cooked in counts in full', () => {
  const r = readRecipe(pool, { lines: ['For the marinade:', '2 tbsp soy sauce', 'For the chicken:', '1 lb chicken breast'], steps: 'Marinate the chicken. Pour the marinade into the pan and simmer.' });
  assert.deepEqual(r.items.map((i) => i.marinade), [true, false]);
  assert.equal(r.marinadeUsed, 'all');
  assert.equal(readRecipe(pool, { lines: ['1 egg'], steps: 'Fry it.' }).marinadeUsed, 'none');
});

test('a real tuna recipe: raw fish, weights in nested brackets, and a line holding three foods', () => {
  const r = readRecipe(pool, { title: 'Ahi', makes: '2', lines: ['2 ahi tuna (yellowfin tuna) steaks ((about 4 oz. each, 1" thick - see notes for thinner or thicker))', '2 tablespoons soy sauce ((preferably low sodium, see notes))', '1 tablespoon toasted sesame oil (see notes)', '1 tablespoon honey', '1/2 teaspoon kosher salt', 'green onions, toasted sesame seeds, and lime wedges (for serving (optional))', 'Salt and pepper to taste'],
    steps: 'Mix the soy sauce, sesame oil, honey and salt. Pour over the tuna and marinate 10 minutes. Sear 2 minutes a side.' });
  assert.deepEqual([r.items[0].food.name, Math.round(r.items[0].grams)], ['Ahi tuna, raw weight', 227]);
  assert.deepEqual(r.items.slice(5).map((i) => i.food.name), ['Onions, green, raw', 'Sesame seeds', 'Lime, raw', 'Salt', 'Black pepper']);
  assert.deepEqual(r.items.filter((i) => i.marinade).map((i) => i.food.name).slice(0, 4), ['Soy sauce', 'Sesame oil', 'Honey', 'Salt']);
  assert.equal(r.meat, 227);
});

test('a meal in plain words splits into foods with amounts', () => {
  const names = (t) => splitMeal(t).map((p) => [p.name, p.amount.n, p.amount.unit ?? null]);
  assert.deepEqual(names('I had two eggs, toast with butter, and a latte for breakfast'), [['eggs', 2, null], ['bread white toasted', null, null], ['butter', null, null], ['latte', 1, null]]);
  assert.deepEqual(names('6 oz grilled chicken breast, 1.5 cups white rice & half an avocado.'), [['grilled chicken breast', 6, 'oz'], ['white rice', 1.5, 'cup'], ['avocado', 0.5, null]]);
  assert.deepEqual(names('turkey and cheese sandwich'), [['turkey and cheese sandwich', null, null]]);
  assert.equal(splitMeal('a bowl of oatmeal')[0].vague, true);
  assert.equal(splitMeal('1 cup of oatmeal')[0].vague, false);
  assert.deepEqual([splitMeal(''), splitMeal(' , and ')], [[], []]);
  for (const t of ['two eggs and toast', '150 g salmon', 'chicken, rice']) assert.ok(soundsLikeMeal(t), t);
  for (const t of ['mac and cheese', 'greek yogurt', '350', 'chipotle chicken bowl', '2% milk', 'milk 2%']) assert.ok(!soundsLikeMeal(t), t);
});
