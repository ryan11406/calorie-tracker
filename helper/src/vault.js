// The helper's only storage: the encrypted Fitbit token, sign-in state, rate counters and
// backups that the phone encrypted before sending.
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
    } else if (op === 'backup') {
      // Text over the per-value size limit is split into parts. Only the newest few are kept.
      const id = String(now);
      const parts = Math.ceil(value.length / 100000);
      for (let i = 0; i < parts; i++) await s.put(`backup:${id}:${i}`, value.slice(i * 100000, (i + 1) * 100000));
      const list = [{ id, at: now, parts }, ...((await s.get('backups')) || [])];
      for (const old of list.splice(limit)) for (let i = 0; i < old.parts; i++) await s.delete(`backup:${old.id}:${i}`);
      await s.put('backups', list);
      out = id;
    } else if (op === 'backups') {
      out = ((await s.get('backups')) || []).map(({ id, at }) => ({ id, at }));
    } else if (op === 'restore') {
      const found = ((await s.get('backups')) || []).find((b) => b.id === key);
      if (found) {
        out = '';
        for (let i = 0; i < found.parts; i++) out += await s.get(`backup:${key}:${i}`);
      }
    } else if (op === 'wipe') {
      await s.deleteAll();
    }
    return Response.json({ out });
  }
}
