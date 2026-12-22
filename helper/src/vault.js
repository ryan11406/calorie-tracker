// The helper's only storage: the encrypted Fitbit token, sign-in state and rate counters.
export class Vault {
  constructor(ctx) { this.storage = ctx.storage; }

  async fetch(request) {
    const { op, key, value, limit, ttl } = await request.json();
    const s = this.storage;
    const now = Date.now();
    let out = null;
    if (op === 'get') {
      const row = await s.get(key);
      out = row && (!row.expires || row.expires > now) ? row.value : null;
    } else if (op === 'put') {
      await s.put(key, { value, expires: ttl ? now + ttl * 1000 : 0 });
    } else if (op === 'delete') {
      await s.delete(key);
    } else if (op === 'hit' || op === 'peek') {
      // Fixed window counter: ttl is the window length in seconds.
      const window = Math.floor(now / (ttl * 1000));
      const row = await s.get(key);
      const count = row && row.window === window ? row.count : 0;
      if (op === 'hit' && count < limit) await s.put(key, { window, count: count + 1 });
      out = count < limit;
    } else if (op === 'wipe') {
      await s.deleteAll();
    }
    return Response.json({ out });
  }
}
