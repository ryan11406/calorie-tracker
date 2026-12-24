// Backups are encrypted on the phone. Only the passphrase can open them.
import { DATA_STORES } from './store.js';

export const ITERATIONS = 600000;
const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s); };
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// The key can't be read back out, so it is safe to keep on the phone for automatic backups.
export async function makeKey(passphrase, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return { key, salt };
}

const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

export async function seal({ key, salt }, payload) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const packed = await pipe(new TextEncoder().encode(JSON.stringify(payload)), new CompressionStream('gzip'));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, packed);
  return JSON.stringify({ app: 'plate', v: 1, salt: b64(salt), iv: b64(iv), data: b64(new Uint8Array(data)) });
}

export async function unseal(text, passphrase) {
  let box;
  try { box = JSON.parse(text); } catch { /* handled below */ }
  if (box?.app !== 'plate' || box.v !== 1) throw new Error('That is not a Plate backup file.');
  const { key } = await makeKey(passphrase, unb64(box.salt));
  let packed;
  try {
    packed = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.data));
  } catch { throw new Error('Wrong passphrase, or the file is damaged.'); }
  const payload = JSON.parse(new TextDecoder().decode(await pipe(new Uint8Array(packed), new DecompressionStream('gzip'))));
  // Older backups were made before these parts existed.
  for (const name of ['burns', 'weights', 'body']) if (payload.data && !payload.data[name]) payload.data[name] = [];
  if (!DATA_STORES.every((n) => Array.isArray(payload.data?.[n]) && payload.data[n].every((r) => r?.id))) throw new Error('This backup is incomplete.');
  return payload;
}
