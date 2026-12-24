import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { Vault, patient, recipeText, trimStory } from '../helper/src/index.js';
import { sign } from '../helper/src/oauth1.js';

const CODE = 'x'.repeat(40);
const makeEnv = (extra = {}) => {
  const map = new Map();
  const vault = new Vault({ storage: {
    get: async (k) => map.get(k), put: async (k, v) => void map.set(k, v),
    delete: async (k) => void map.delete(k), deleteAll: async () => map.clear(),
  } });
  return {
    map, ACCESS_CODE: CODE, APP_ORIGIN: 'https://ryan11406.github.io', GEMINI_MODEL: 'm',
    VAULT: { idFromName: () => 1, get: () => ({ fetch: (url, init) => vault.fetch(new Request(url, init)) }) },
    ...extra,
  };
};
const call = (env, path, { code = CODE, ...init } = {}) =>
  worker.fetch(new Request('https://h.example.workers.dev' + path, { ...init, headers: { Authorization: `Bearer ${code}`, ...init.headers } }), env);
const withFetch = async (fake, run) => {
  const real = globalThis.fetch;
  globalThis.fetch = fake;
  try { await run(); } finally { globalThis.fetch = real; }
};

test('OAuth 1.0 signature matches the published specification example', async () => {
  const got = await sign('GET', 'http://photos.example.net/photos', {
    oauth_consumer_key: 'dpf43f3p2l4k3l03', oauth_token: 'nnch734d00sl2jdk', oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: '1191242096', oauth_nonce: 'kllo9940pd9333jh', oauth_version: '1.0', file: 'vacation.jpg', size: 'original',
  }, 'kd94hf93k423kf44', 'pfkkdhi9sl3r4s00');
  assert.equal(got, 'tR3+Ty81lMeYAr/Fid0kMTYa/WM=');
});

test('every route needs the access code', async () => {
  const env = makeEnv();
  for (const [method, path] of [['GET', '/ping'], ['GET', '/barcode/012345678905'], ['POST', '/photo'], ['POST', '/recipe'], ['POST', '/label'], ['POST', '/describe'], ['GET', '/restaurant?q=a'], ['GET', '/foods?ids=1'], ['POST', '/nearby'], ['POST', '/auth/start'], ['GET', '/activity?from=2026-12-21&days=2'], ['GET', '/weight?from=2026-12-21&days=2'], ['GET', '/body?from=2026-12-21&days=2'], ['POST', '/backup'], ['GET', '/backup'], ['GET', '/backup/1'], ['DELETE', '/data']]) {
    assert.equal((await call(env, path, { method, code: 'nope' })).status, 401, path);
  }
  assert.equal((await call(env, '/ping')).status, 200);
});

test('wrong guesses get blocked but the right code still works', async () => {
  const env = makeEnv();
  let last;
  for (let i = 0; i < 25; i++) last = await call(env, '/ping', { code: 'bad' });
  assert.equal(last.status, 429);
  assert.equal((await call(env, '/ping')).status, 200);
});

test('a short or missing access code locks the helper', async () => {
  assert.equal((await call(makeEnv({ ACCESS_CODE: 'short' }), '/ping', { code: 'short' })).status, 503);
});

test('barcode lookup passes the product through and reports misses', async () => {
  await withFetch(async (url) => (String(url).includes('111111111111') ? new Response('{}', { status: 404 }) : Response.json({ status: 1, product: { product_name: 'Test' } })), async () => {
    assert.equal((await (await call(makeEnv(), '/barcode/012345678905')).json()).found, true);
    assert.equal((await (await call(makeEnv(), '/barcode/111111111111')).json()).found, false);
  });
});

test('photo limit is reported plainly', async () => {
  await withFetch(async () => new Response('{}', { status: 429 }), async () => {
    const res = await call(makeEnv({ GEMINI_API_KEY: 'k' }), '/photo', { method: 'POST', body: '{"image":"abc"}' });
    assert.equal(res.status, 429);
    assert.match((await res.json()).error, /by hand/);
  });
});

test('restaurant search returns a list even for one result', async () => {
  await withFetch(async () => Response.json({ foods: { food: { food_id: '1' } } }), async () => {
    const res = await call(makeEnv({ FATSECRET_KEY: 'k', FATSECRET_SECRET: 's' }), '/restaurant?q=taco');
    assert.equal((await res.json()).foods.length, 1);
  });
});

test('Google sign-in stores an encrypted token and reads steps', async () => {
  const env = makeEnv({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' });
  assert.equal((await call(env, '/activity?from=2026-12-21&days=2')).status, 409);
  const { url } = await (await call(env, '/auth/start', { method: 'POST' })).json();
  const state = new URL(url).searchParams.get('state');
  await withFetch(async (u) => {
    if (String(u).includes('oauth2')) return Response.json({ access_token: 'a', refresh_token: 'very-secret-token' });
    const civilStartTime = { date: { year: 2026, month: 12, day: 21 } };
    if (String(u).includes('/steps/')) return Response.json({ rollupDataPoints: [{ civilStartTime, steps: { countSum: '4321' } }] });
    if (String(u).includes('/active-energy-burned/')) return Response.json({ rollupDataPoints: [{ civilStartTime, activeEnergyBurned: { kcalSum: 610.5 } }] });
    // 05:30 UTC on the 22nd is still the 21st in Los Angeles.
    return Response.json({ dataPoints: [{ exercise: { interval: { startTime: '2026-12-22T05:30:00Z', endTime: '2026-12-22T06:10:00Z', startUtcOffset: '-28800s' }, displayName: 'Run', activeDuration: '1800s', metricsSummary: { caloriesKcal: 380 } } }] });
  }, async () => {
    assert.equal((await call(env, '/auth/callback?state=wrong&code=c')).status, 400);
    assert.equal((await call(env, `/auth/callback?state=${state}&code=c`)).status, 200);
    assert.equal((await call(env, `/auth/callback?state=${state}&code=c`)).status, 400, 'state works once');
    assert.ok(!JSON.stringify([...env.map]).includes('very-secret-token'));
    const { days } = await (await call(env, '/activity?from=2026-12-21&days=2')).json();
    assert.deepEqual(days, [
      { date: '2026-12-21', steps: 4321, active: 610.5, workouts: [{ name: 'Run', minutes: 30, kcal: 380 }] },
      { date: '2026-12-22', steps: null, active: null, workouts: [] },
    ]);
    assert.equal((await call(env, '/data', { method: 'DELETE' })).status, 200);
    assert.equal((await call(env, '/activity?from=2026-12-21&days=2')).status, 409);
  });
});

test('weight keeps the last weigh-in of each local day, in pounds', async () => {
  const env = makeEnv({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' });
  assert.equal((await call(env, '/weight?from=2026-12-21&days=2')).status, 409);
  const { url } = await (await call(env, '/auth/start', { method: 'POST' })).json();
  const at = (physicalTime, weightGrams) => ({ weight: { sampleTime: { physicalTime, utcOffset: '-28800s' }, weightGrams } });
  let refuse = false;
  let asked;
  await withFetch(async (u) => {
    if (String(u).includes('oauth2')) return Response.json({ access_token: 'a', refresh_token: 'r' });
    asked = new URL(u);
    if (refuse) return Response.json({ error: { message: 'no scope' } }, { status: 403 });
    // Newest first, as Google sends them. 05:30 UTC on the 22nd is still the 21st in Los Angeles.
    return Response.json({ dataPoints: [at('2026-12-22T15:00:00Z', 85000), at('2026-12-22T05:30:00Z', 86182.55), at('2026-12-21T15:00:00Z', 85500), at('2026-12-21T16:00:00Z', 0), {}] });
  }, async () => {
    await call(env, `/auth/callback?state=${new URL(url).searchParams.get('state')}&code=c`);
    const got = await (await call(env, '/weight?from=2026-12-21&days=2')).json();
    assert.deepEqual(got, { weights: [{ date: '2026-12-21', lb: 190 }, { date: '2026-12-22', lb: 187.4 }] });
    assert.match(asked.pathname, /\/weight\/dataPoints:reconcile$/);
    assert.equal(asked.searchParams.get('filter'), 'weight.sample_time.civil_time >= "2026-12-21" AND weight.sample_time.civil_time < "2026-12-23"');
    assert.equal((await call(env, '/weight?from=2026-12-21&days=91')).status, 400);
    assert.equal((await call(env, '/weight?from=junk')).status, 400);
    refuse = true;
    const no = await call(env, '/weight?from=2026-12-21&days=2');
    assert.equal(no.status, 403);
    assert.match((await no.json()).error, /allow all three/);
  });
});

test('sleep counts for the day you woke, and survives without heart rate', async () => {
  const env = makeEnv({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' });
  const { url } = await (await call(env, '/auth/start', { method: 'POST' })).json();
  const night = (startTime, endTime, minutesAsleep) => ({ sleep: { interval: { startTime, endTime, endUtcOffset: '-28800s' }, summary: { minutesAsleep } } });
  let heart = true;
  const asked = [];
  await withFetch(async (u) => {
    if (String(u).includes('oauth2')) return Response.json({ access_token: 'a', refresh_token: 'r' });
    const at = new URL(u);
    asked.push(at);
    if (at.pathname.includes('daily-resting')) return heart ? Response.json({ dataPoints: [{ dailyRestingHeartRate: { date: { year: 2026, month: 12, day: 22 }, beatsPerMinute: '58' } }] }) : Response.json({ error: {} }, { status: 500 });
    // A second page holds a nap on the 22nd.
    if (at.searchParams.get('pageToken')) return Response.json({ dataPoints: [night('2026-12-22T22:00:00Z', '2026-12-22T22:30:00Z', '30'), {}] });
    return Response.json({ dataPoints: [night('2026-12-22T07:00:00Z', '2026-12-22T15:00:00Z', '430'), night('2026-12-21T07:00:00Z', '2026-12-21T14:00:00Z')], nextPageToken: 'more' });
  }, async () => {
    await call(env, `/auth/callback?state=${new URL(url).searchParams.get('state')}&code=c`);
    assert.deepEqual(await (await call(env, '/body?from=2026-12-21&days=2')).json(), { days: [{ date: '2026-12-21', sleep: 420, resting: null }, { date: '2026-12-22', sleep: 460, resting: 58 }] });
    assert.ok(asked.some((a) => a.searchParams.get('filter') === 'sleep.interval.civil_end_time >= "2026-12-21" AND sleep.interval.civil_end_time < "2026-12-23"' && a.searchParams.get('pageSize') === '25'));
    assert.ok(asked.some((a) => a.searchParams.get('filter') === 'daily_resting_heart_rate.date >= "2026-12-21" AND daily_resting_heart_rate.date < "2026-12-23"'));
    heart = false;
    assert.equal((await (await call(env, '/body?from=2026-12-21&days=2')).json()).days[1].sleep, 460);
    assert.equal((await call(env, '/body?from=2026-12-21&days=32')).status, 400);
  });
});

test('a busy photo model falls back to the backup', async () => {
  const asked = [];
  await withFetch(async (u) => {
    asked.push(String(u));
    return asked.length === 1 ? new Response('{}', { status: 503 }) : Response.json({ candidates: [{ content: { parts: [{ text: '{"foods":[]}' }] } }] });
  }, async () => {
    const res = await call(makeEnv({ GEMINI_API_KEY: 'k', GEMINI_BACKUP_MODEL: 'backup' }), '/photo', { method: 'POST', body: '{"image":"abc"}' });
    assert.equal(res.status, 200);
    assert.match(asked[1], /models\/backup:/);
  });
});

test('backups round-trip, only five are kept, and delete removes them', async () => {
  const env = makeEnv();
  const ids = [];
  const real = Date.now;
  let tick = real();
  Date.now = () => ++tick;
  try {
    for (let i = 0; i < 6; i++) {
      const res = await call(env, '/backup', { method: 'POST', body: JSON.stringify({ app: 'plate', v: 1, data: String(i).repeat(250000) }) });
      ids.push((await res.json()).id);
    }
  } finally { Date.now = real; }
  const { backups } = await (await call(env, '/backup')).json();
  assert.deepEqual(backups.map((b) => b.id), ids.slice(1).reverse());
  assert.equal((await (await call(env, '/backup/' + ids[5])).json()).data, '5'.repeat(250000));
  assert.equal((await call(env, '/backup/' + ids[0])).status, 404);
  assert.equal([...env.map.keys()].some((k) => k.startsWith(`backup:${ids[0]}`)), false);
  assert.equal((await call(env, '/backup', { method: 'POST', body: '{"food":"plain"}' })).status, 400);
  await call(env, '/data', { method: 'DELETE' });
  assert.equal(env.map.has('backups'), false);
});

test('food details come back for several ids, and one failure does not lose the rest', async () => {
  await withFetch(async (u) => {
    const q = new URL(u).searchParams;
    return Response.json(q.get('food_id') === '2' ? { error: { code: 106, message: 'Invalid ID' } } : { food: { food_id: q.get('food_id') } });
  }, async () => {
    const env = makeEnv({ FATSECRET_KEY: 'k', FATSECRET_SECRET: 's' });
    assert.deepEqual((await (await call(env, '/foods?ids=1,2,3')).json()).foods.map((f) => f.food_id), ['1', '3']);
    assert.equal((await call(env, '/foods?ids=2')).status, 502);
    assert.equal((await call(env, '/foods?ids=1;drop')).status, 400);
  });
});

test('food details fall back to the oldest FatSecret version, within the call limit', async () => {
  let calls = 0;
  await withFetch(async (u) => (++calls && new URL(u).searchParams.get('method') !== 'food.get.v2' ? Response.json({ error: { code: 10, message: 'Unknown method' } }) : Response.json({ food: { food_id: '9' } })), async () => {
    const many = Array.from({ length: 20 }, (_, i) => i + 1).join(',');
    // An earlier test may have settled on a newer version, which this account now refuses.
    await call(makeEnv({ FATSECRET_KEY: 'k', FATSECRET_SECRET: 's' }), '/foods?ids=9');
    calls = 0;
    const res = await call(makeEnv({ FATSECRET_KEY: 'k', FATSECRET_SECRET: 's' }), '/foods?ids=' + many);
    assert.equal((await res.json()).foods.length, 20);
    assert.ok(calls < 40, String(calls));
  });
});

const PAGE = `<html><script type="application/ld+json">{"@graph":[{"@type":"WebPage"},{"@type":["Recipe","Thing"],"name":"Test &amp; chicken","recipeYield":["4","4 servings"],"recipeIngredient":["2 lb chicken thighs","&frac12; cup soy sauce"],"nutrition":{"calories":"431 kcal"},"recipeInstructions":[{"@type":"HowToSection","itemListElement":[{"@type":"HowToStep","text":"Marinate <b>overnight</b>."}]}]}]}</script></html>`;
const importing = async (body, pages, answer = { title: 'T', servings: 4, marinadeUsed: 'drained', ingredients: [{ line: 'a', names: ['A'], grams: 1, raw: 1, marinade: false, soaked: false }] }) => {
  const real = globalThis.fetch;
  const seen = { pages: [], prompt: '' };
  globalThis.fetch = async (u, init) => {
    if (String(u).includes('generativelanguage')) { seen.prompt = JSON.parse(init.body).contents[0].parts[0].text; return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] }); }
    seen.pages.push(String(u));
    return pages(String(u));
  };
  try {
    const res = await call(makeEnv({ GEMINI_API_KEY: 'k' }), '/recipe', { method: 'POST', body: JSON.stringify(body) });
    return { ...seen, status: res.status, data: await res.json() };
  } finally { globalThis.fetch = real; }
};
const html = (text) => new Response(text, { headers: { 'Content-Type': 'text/html' } });

test('a recipe link sends only the recipe itself to the model', async () => {
  const r = await importing({ url: 'http://food.example.com/r' }, () => html('<p>secret page chrome</p>' + PAGE));
  assert.equal(r.status, 200);
  assert.equal(r.data.siteKcal, 431);
  assert.deepEqual(r.pages, ['https://food.example.com/r']);
  for (const part of ['Test & chicken', '½ cup soy sauce', 'Marinate overnight']) assert.ok(r.prompt.includes(part), part);
  assert.ok(!r.prompt.includes('page chrome'));
});

test('a page without recipe data falls back to its text, and pasted text works', async () => {
  const r = await importing({ url: 'https://food.example.com/r' }, () => html('<script>bad()</script><h2>Ingredients</h2><li>2 cups rice</li>'));
  assert.ok(r.prompt.includes('2 cups rice') && !r.prompt.includes('bad()'));
  const pasted = await importing({ text: 'Ingredients: 1 egg, 2 slices bread. Fry.' }, () => { throw new Error('no page needed'); });
  assert.equal(pasted.status, 200);
});

test('recipe links stay on the public web, even after a redirect', async () => {
  for (const url of ['https://localhost/x', 'https://10.0.0.1/x', 'https://[::1]/x', 'ftp://a.com/x', 'https://a.com:8443/x', 'https://u:p@a.com/x', 'https://calorie-helper.x.workers.dev/data', 'nonsense']) {
    const r = await importing({ url }, () => html(PAGE));
    assert.equal(r.status, 400, url);
    assert.equal(r.pages.length, 0, url);
  }
  const hop = await importing({ url: 'https://a.example.com/x' }, () => new Response(null, { status: 302, headers: { Location: 'https://169.254.169.254/latest' } }));
  assert.equal(hop.status, 400);
  assert.equal(hop.pages.length, 1);
});

test('a site that refuses is reported, not worked around', async () => {
  const r = await importing({ url: 'https://a.example.com/x' }, () => new Response('no', { status: 403 }));
  assert.equal(r.status, 502);
  assert.match(r.data.error, /paste it here/);
  assert.equal(r.pages.length, 1);
  const none = await importing({ url: 'https://a.example.com/x' }, () => html(PAGE), { title: '', servings: 0, marinadeUsed: 'none', ingredients: [] });
  assert.equal(none.status, 422);
});

test('big pages stay inside the free plan’s processing time', () => {
  const junk = Array.from({ length: 6000 }, (_, i) => `<div class="c-${i}"><p>Some text ${i} &amp; more</p><script>window.q=[${i}]</script></div>`).join('\n');
  const page = `<title>Best stew</title><nav>Ingredients guide</nav>${junk}<h2>Ingredients</h2><ul><li>2 lb beef</li><li>1 onion</li></ul>${junk}`;
  recipeText(page);
  const start = process.cpuUsage();
  const { text } = recipeText(page);
  const used = process.cpuUsage(start);
  assert.ok(text.includes('2 lb beef') && text.startsWith('Best stew'));
  assert.ok((used.user + used.system) / 1000 < 8, `${(used.user + used.system) / 1000} ms`);
});

test('a slow answer keeps the line open and still delivers', async () => {
  const later = (value, fail) => new Promise((ok, no) => { setTimeout(() => (fail ? no(new Error('secret detail')) : ok(value)), 60); });
  const slow = await patient(later({ a: 1 }), {}, 10, 10);
  const text = await slow.text();
  assert.match(text, /^ {2,}\{/);
  assert.deepEqual(JSON.parse(text), { a: 1 });
  const failed = await (await patient(later(null, true), {}, 10, 10)).json();
  assert.deepEqual(failed, { error: 'Something went wrong in the helper.' });
  await assert.rejects(patient(Promise.reject(new Error('fast')), {}, 50));
});

test('a long page in many pieces is read cheaply, and only as far as needed', async () => {
  const junk = 'x<p>words</p>'.repeat(200000);
  const run = async (body) => {
    let sent = 0;
    const bytes = new TextEncoder().encode(body);
    const stream = () => new ReadableStream({ pull(c) { if (sent >= bytes.length) { c.close(); return; } c.enqueue(bytes.slice(sent, sent + 8192)); sent += 8192; } });
    const go = () => { sent = 0; return importing({ url: 'https://a.example.com/x' }, () => new Response(stream(), { headers: { 'Content-Type': 'text/html' } })); };
    await go();
    const start = process.cpuUsage();
    const r = await go();
    const used = process.cpuUsage(start);
    return { r, sent, size: bytes.length, ms: (used.user + used.system) / 1000 };
  };
  const top = await run(PAGE + junk);
  assert.equal(top.r.data.siteKcal, 431);
  assert.ok(top.sent < 50000, `read ${top.sent}`);
  const end = await run(junk + PAGE);
  assert.equal(end.r.data.siteKcal, 431);
  console.log(`# whole-page read: ${end.ms.toFixed(1)} ms for ${(end.size / 1e6).toFixed(1)} MB in ${Math.ceil(end.size / 8192)} pieces`);
});

test('when the models are busy, a tidy recipe is handed to the app instead of failing', async () => {
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (u) => { if (String(u).includes('generativelanguage')) { asked.push(/models\/([^:]+)/.exec(u)[1]); return new Response('{}', { status: 429 }); } return html(PAGE); };
  try {
    const env = makeEnv({ GEMINI_API_KEY: 'k', GEMINI_MODEL: 'main', GEMINI_BACKUP_MODEL: 'backup' });
    const res = await call(env, '/recipe', { method: 'POST', body: JSON.stringify({ url: 'https://a.example.com/x' }) });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual(asked, ['main', 'backup']);
    assert.deepEqual(data.plain, { title: 'Test & chicken', makes: '4, 4 servings', lines: ['2 lb chicken thighs', '½ cup soy sauce'], steps: 'Marinate overnight .' });
    assert.equal((await call(env, '/recipe', { method: 'POST', body: JSON.stringify({ text: 'Ingredients: one egg and toast' }) })).status, 429);
  } finally { globalThis.fetch = real; }
});

test('the story and the comments are not sent, the title, servings, list and steps are', async () => {
  const story = 'My grandmother loved these simple ingredients. '.repeat(120);
  const recipe = 'Ingredients\n2 lb beef\n1 cup stock\n2 tbsp flour\n3 cloves garlic\nInstructions\nBrown the beef. Marinate first if you like. Simmer for 2 hours until the meat is tender, then rest it for ten minutes before serving with bread and a green salad on the side. Season it well and keep any leftovers in the fridge for three days.';
  const pasted = `Best Beef Stew\n${story}\nServes 6\n${recipe}\n12 comments\nAmazing! I used 3 cups of wine.`;
  const cut = trimStory(pasted);
  assert.ok(cut.startsWith('Best Beef Stew\nServes 6\nIngredients\n2 lb beef'), cut.slice(0, 80));
  assert.ok(cut.includes('leftovers') && !cut.includes('grandmother') && !cut.includes('Amazing'));
  assert.ok(cut.length < pasted.length / 8);
  assert.equal(trimStory('2 eggs, 1 cup milk. Whisk.'), '2 eggs, 1 cup milk. Whisk.');
  const page = await importing({ url: 'https://a.example.com/x' }, () => html(`<title>Best Beef Stew</title><p>${story}</p><p>Servings: 6</p><h2>Ingredients</h2>${recipe.split('\n').slice(1).map((l) => `<li>${l}</li>`).join('')}<h3>Leave a comment</h3><p>Amazing!</p>`));
  const sent = page.prompt.split('--- RECIPE ---')[1];
  assert.ok(sent.includes('2 lb beef') && sent.includes('Servings: 6') && sent.includes('leftovers') && !sent.includes('grandmother') && !sent.includes('Amazing'), sent.slice(0, 300));
});

const answering = (reply, run) => { const sent = []; return withFetch(async (u, init) => { sent.push({ url: String(u), body: JSON.parse(init.body) }); return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }] }); }, () => run(sent)); };

test('a described meal goes to the model as data, cut to a sane length, and comes back as foods', async () => {
  const env = makeEnv({ GEMINI_API_KEY: 'k' });
  const reply = { foods: [{ said: 'two eggs', name: 'Egg, fried', count: 2, grams: 92, stated: false }] };
  await answering(reply, async (sent) => {
    const res = await call(env, '/describe', { method: 'POST', body: JSON.stringify({ text: 'two eggs ' + 'x'.repeat(9000) }) });
    assert.deepEqual(await res.json(), reply);
    assert.ok(sent[0].body.contents[0].parts[0].text.length < 5000);
    assert.equal((await call(env, '/describe', { method: 'POST', body: '{"text":" "}' })).status, 400);
    assert.equal(sent.length, 1);
  });
  assert.ok(![...env.map.values()].some((v) => JSON.stringify(v).includes('eggs')), 'nothing about the meal is stored');
});

test('a label the first model fumbles gets one more look by the other, with no fixed form', async () => {
  const env = makeEnv({ GEMINI_API_KEY: 'k', GEMINI_MODEL: 'main', GEMINI_BACKUP_MODEL: 'backup' });
  const good = Response.json({ candidates: [{ content: { parts: [{ text: '{"numbers":{"kcal":230}}' }] } }] });
  for (const bad of [Response.json({ error: { message: 'bad schema' } }, { status: 400 }), Response.json({ candidates: [{ content: { parts: [{ text: '{"numbers":{}}' }] } }] })]) {
    const sent = [];
    await withFetch(async (u, init) => { sent.push([String(u), JSON.parse(init.body)]); return sent.length === 1 ? bad : good.clone(); }, async () => {
      const res = await call(env, '/label', { method: 'POST', body: '{"image":"abc"}' });
      assert.equal((await res.json()).numbers.kcal, 230);
    });
    assert.ok(sent[0][0].includes('main') && sent[0][1].generationConfig.responseSchema);
    assert.ok(sent[1][0].includes('backup') && !sent[1][1].generationConfig.responseSchema);
  }
});

test('a label is only accepted when its calories could be read', async () => {
  const env = makeEnv({ GEMINI_API_KEY: 'k' });
  const send = () => call(env, '/label', { method: 'POST', body: '{"image":"abc"}' });
  await answering({ readable: true, serving: '1 bar', grams: 50, numbers: { kcal: 200, protein: 10 } }, async (sent) => {
    assert.equal((await (await send()).json()).numbers.kcal, 200);
    assert.equal(sent[0].body.contents[0].parts[0].inline_data.data, 'abc');
  });
  await answering({ serving: null, grams: 131, name: null, numbers: { kcal: 230, protein: null, fat: '13g' } }, async () => assert.deepEqual(await (await send()).json(), { readable: true, numbers: { kcal: 230, fat: 13 }, grams: 131 }));
  await answering({ numbers: { kcal: null } }, async (sent) => { assert.equal((await send()).status, 422); assert.equal(sent.length, 2, 'looks twice'); });
  await answering({ numbers: { protein: 10 } }, async () => assert.match((await (await send()).json()).error, /calories/));
  assert.equal((await call(env, '/label', { method: 'POST', body: '{}' })).status, 400);
});

test('nearby places use Geoapify with a key, else OpenStreetMap, and only a rounded location leaves', async () => {
  const ask = (env, body = { lat: 34.052235, lon: -118.243683, miles: 3 }) => call(env, '/nearby', { method: 'POST', body: JSON.stringify(body) });
  const seen = [];
  let down = false;
  await withFetch(async (url, init) => {
    seen.push({ url: String(url), body: String(init?.body || ''), agent: init?.headers?.['User-Agent'] });
    if (String(url).includes('geoapify')) {
      if (down) return new Response('{}', { status: 500 });
      return Response.json({ features: String(url).includes('name=Costco') ? [{ properties: { name: 'Costco', lat: 34.1, lon: -118.2 } }] : [{ properties: { name: 'Taco Bell #12', lat: 34.05, lon: -118.24, housenumber: '1', street: 'Main St', datasource: { raw: { brand: 'Taco Bell' } } } }, { properties: { lat: 1, lon: 1 } }] });
    }
    return Response.json({ elements: [{ type: 'way', center: { lat: 34.06, lon: -118.25 }, tags: { brand: 'Subway', name: 'Subway' } }] });
  }, async () => {
    const keyed = makeEnv({ GEOAPIFY_KEY: 'secret-key' });
    const got = await (await ask(keyed)).json();
    assert.equal(got.source, 'geoapify');
    assert.deepEqual(got.places.map((p) => [p.name, p.chain, p.address]), [['Taco Bell', true, '1 Main St'], ['Costco', false, '']]);
    down = true;
    assert.equal((await (await ask(keyed)).json()).source, 'osm');
    seen.length = 0;
    const free = await (await ask(makeEnv())).json();
    assert.deepEqual(free, { source: 'osm', places: [{ name: 'Subway', chain: true, lat: 34.06, lon: -118.25, address: '' }] });
    assert.ok(seen[0].body.includes('34.052%2C-118.244') && !seen[0].body.includes('34.0522') && seen[0].agent.includes('github.com'), seen[0].body);
    for (const bad of [{}, { lat: 'x', lon: 1, miles: 3 }, { lat: 34, lon: -118, miles: 500 }]) assert.equal((await ask(makeEnv(), bad)).status, 400);
  });
  await withFetch(async () => new Response('The server is currently overloaded.', { status: 200 }), async () => {
    const res = await ask(makeEnv());
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /busy/);
  });
  await withFetch(async (url) => { throw new Error(`failed ${url}`); }, async () => {
    const text = await (await ask(makeEnv({ GEOAPIFY_KEY: 'secret-key' }))).text();
    assert.ok(!text.includes('secret-key'), text);
  });
});
