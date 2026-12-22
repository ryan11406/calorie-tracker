import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { Vault } from '../helper/src/index.js';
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
  for (const [method, path] of [['GET', '/ping'], ['GET', '/barcode/012345678905'], ['POST', '/photo'], ['GET', '/restaurant?q=a'], ['GET', '/foods?ids=1'], ['POST', '/auth/start'], ['GET', '/activity?from=2026-12-21&days=2'], ['POST', '/backup'], ['GET', '/backup'], ['GET', '/backup/1'], ['DELETE', '/data']]) {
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
