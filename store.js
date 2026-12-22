// Settings on the phone. The database name is unique because SwingLab shares this web origin.
let db;
const open = () => db || (db = new Promise((resolve, reject) => {
  const r = indexedDB.open('calorie-tracker', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('settings');
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => { db = null; reject(r.error); };
}));

async function run(mode, fn) {
  const tx = (await open()).transaction('settings', mode);
  const request = fn(tx.objectStore('settings'));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export const get = (key) => run('readonly', (s) => s.get(key));
export const set = (key, value) => run('readwrite', (s) => s.put(value, key));
