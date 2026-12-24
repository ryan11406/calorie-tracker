// Everything kept on the phone. The database name is unique because SwingLab shares this web origin.
// Upgrades only ever add stores, so an update can't erase saved data.
export const DATA_STORES = ['entries', 'foods', 'meals', 'burns', 'weights', 'body'];
let db;
const open = () => db || (db = new Promise((resolve, reject) => {
  const r = indexedDB.open('calorie-tracker', 7);
  r.onupgradeneeded = () => {
    const have = r.result.objectStoreNames;
    if (!have.contains('settings')) r.result.createObjectStore('settings');
    // 'short' holds FatSecret details for under 24 hours. It is never backed up.
    // 'photos' holds pictures of logged meals. They stay on this phone and aren't backed up.
    for (const name of [...DATA_STORES, 'short', 'photos']) if (!have.contains(name)) r.result.createObjectStore(name, { keyPath: 'id' });
  };
  r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); resolve(r.result); };
  r.onerror = () => { db = null; reject(r.error); };
}));

async function run(names, mode, fn) {
  const tx = (await open()).transaction(names, mode);
  const request = fn(tx);
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export const get = (key) => run('settings', 'readonly', (t) => t.objectStore('settings').get(key));
export const set = (key, value) => run('settings', 'readwrite', (t) => t.objectStore('settings').put(value, key));
export const one = (name, id) => run(name, 'readonly', (t) => t.objectStore(name).get(id));
export const ids = (name) => run(name, 'readonly', (t) => t.objectStore(name).getAllKeys());
export const clear = (name) => run(name, 'readwrite', (t) => { t.objectStore(name).clear(); });
export const all = (name) => run(name, 'readonly', (t) => t.objectStore(name).getAll());
export const put = (name, ...rows) => run(name, 'readwrite', (t) => { rows.forEach((r) => t.objectStore(name).put(r)); });
export const remove = (name, id) => run(name, 'readwrite', (t) => { t.objectStore(name).delete(id); });
// Restore swaps everything in one transaction: it all lands, or nothing changes.
export const replaceAll = (data, settings) => run([...DATA_STORES, 'settings'], 'readwrite', (t) => {
  for (const name of DATA_STORES) {
    const s = t.objectStore(name);
    s.clear();
    (data[name] || []).forEach((row) => s.put(row));
  }
  Object.entries(settings).forEach(([k, v]) => t.objectStore('settings').put(v, k));
});
