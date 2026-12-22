import * as store from './store.js';
import { validBarcode, helperUrl } from './food.js';
import { scanFile, scanLive } from './scanner.js';
import * as ui from './ui.js';
import { fromOpenFoodFacts } from './diary.js';

const $ = (id) => document.getElementById(id);
const el = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
const list = (items) => { const ul = document.createElement('ul'); ul.append(...items.map((t) => el('li', t))); return ul; };

function show(name, content, state) {
  const out = $('out-' + name);
  out.replaceChildren(...[content].flat());
  out.classList.toggle('bad', state === 'bad');
  const dot = $('dot-' + name);
  if (dot) dot.className = 'dot' + (state ? ' ' + state : '');
}

async function api(path, options = {}) {
  const [url, code] = await Promise.all([store.get('url'), store.get('code')]);
  if (!url || !code) throw new Error('Save your helper address and access code first.');
  let res;
  try {
    res = await fetch(url + path, { ...options, headers: { Authorization: `Bearer ${code}`, ...options.headers }, signal: AbortSignal.timeout(45000) });
  } catch { throw new Error('Could not reach the helper. Check your connection and the address.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Helper error ${res.status}.`), data);
  return data;
}

// Runs a task for one card, with the button locked while it works.
async function task(name, button, fn) {
  if (button) button.disabled = true;
  show(name, 'Working…');
  try { await fn(); } catch (e) { show(name, e.message, 'bad'); } finally { if (button) button.disabled = false; }
}

$('save').onclick = () => task('helper', $('save'), async () => {
  const url = helperUrl($('url').value);
  const code = $('code').value.trim();
  if (!url) throw new Error('The address should look like https://calorie-helper.yourname.workers.dev');
  if (code.length < 32) throw new Error('The access code needs at least 32 characters.');
  await store.set('url', url);
  await store.set('code', code);
  const { ready } = await api('/ping');
  const missing = Object.entries(ready).filter(([, ok]) => !ok).map(([k]) => k);
  show('helper', missing.length ? `Connected. Keys still to add: ${missing.join(', ')}.` : 'Connected. All keys are set.', 'ok');
});

$('copy-code').onclick = async () => {
  try { await navigator.clipboard.writeText($('code').value); show('helper', 'Access code copied. Paste it only into this app or your password manager.'); }
  catch { show('helper', 'Could not copy. Try again.', 'bad'); }
};

$('make').onclick = async () => {
  if ($('code').value && !confirm('Replace the current access code? You must update it in Cloudflare too.')) return;
  const code = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  $('code').value = code;
  await store.set('code', code);
  try {
    await navigator.clipboard.writeText(code);
    show('helper', 'New code copied. Paste it into Cloudflare as ACCESS_CODE, then tap Save and test.');
  } catch {
    $('code').type = 'text';
    show('helper', 'New code is in the box. Copy it into Cloudflare as ACCESS_CODE.');
  }
};

async function lookUp(code) {
  $('digits').value = code;
  await task('barcode', $('lookup'), async () => {
    if (!validBarcode(code)) throw new Error('That number fails the barcode check. Scan again or retype it.');
    // A product already saved on the phone works with no signal.
    const saved = (await store.all('foods')).find((f) => f.id === 'off-' + code);
    if (saved) { show('barcode', saved.name, 'ok'); ui.addFood(saved); return; }
    const data = await api('/barcode/' + code);
    const food = data.found ? fromOpenFoodFacts(code, data.product) : null;
    if (!food || food.nutrients.kcal === undefined) {
      const make = Object.assign(el('button', 'Add it from the label'), { className: 'quiet', onclick: () => ui.newFood('off-' + code) });
      show('barcode', [el('div', `${code}: ${food ? 'no calories listed' : 'not in Open Food Facts'}.`), make], 'ok');
      return;
    }
    await store.put('foods', food);
    show('barcode', [el('strong', food.name), el('div', 'Source: Open Food Facts')], 'ok');
    ui.addFood(food);
  });
}

let stopCamera;
const closeCamera = () => { stopCamera?.(); stopCamera = null; $('scan').textContent = 'Scan with camera'; };
$('scan').onclick = async () => {
  if (stopCamera) { closeCamera(); show('barcode', ''); return; }
  $('scan').disabled = true;
  show('barcode', 'Starting camera…');
  try {
    stopCamera = await scanLive($('camera'), (code) => { closeCamera(); lookUp(code); }, () => { closeCamera(); show('barcode', 'Scanning failed. Try "Use a photo".', 'bad'); });
    $('scan').textContent = 'Stop camera';
    show('barcode', 'Hold the barcode inside the picture.');
  } catch {
    closeCamera();
    show('barcode', 'Could not start the scanner. Allow the camera, or try "Use a photo".', 'bad');
  } finally { $('scan').disabled = false; }
};
document.addEventListener('visibilitychange', () => { if (document.hidden && stopCamera) { closeCamera(); show('barcode', ''); } });

$('scan-file').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  show('barcode', 'Reading…');
  try {
    const code = await scanFile(file);
    if (code) await lookUp(code); else show('barcode', 'No barcode found. Get closer and fill the frame.', 'bad');
  } catch { show('barcode', 'Could not load the barcode reader. It needs a connection the first time.', 'bad'); }
};
$('lookup').onclick = () => lookUp($('digits').value.replace(/\s/g, ''));

// Redrawing through a canvas shrinks the photo and drops location and other metadata.
async function shrink(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
}

$('meal').onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  task('photo', null, async () => {
    const image = await shrink(file);
    const data = await api('/photo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image }) });
    const foods = (data.foods || []).map((f) => `${f.name}: about ${Math.round(f.grams)} g (${Math.round(f.confidence * 100)}% sure)${f.hidden?.length ? `. Possibly hidden: ${f.hidden.join(', ')}` : ''}`);
    show('photo', foods.length ? [list(foods), el('div', data.question || ''), el('div', 'Estimate only. Calories come from food databases in Phase 3.')] : 'No food found in that photo.', 'ok');
  });
};

$('search').onclick = () => task('restaurant', $('search'), async () => {
  const q = $('query').value.trim();
  if (!q) throw new Error('Type a restaurant and item.');
  const { foods } = await api('/restaurant?q=' + encodeURIComponent(q));
  // Shown only; FatSecret does not allow these values to be saved.
  show('restaurant', foods.length ? list(foods.map((f) => `${[f.brand_name, f.food_name].filter(Boolean).join(' · ')}. ${f.food_description || ''}`)) : 'No matches.', 'ok');
});
$('query').onkeydown = (e) => { if (e.key === 'Enter') $('search').click(); };

$('steps').onclick = () => ui.sync(true);

// The link is fetched first so the copy happens directly inside a tap, which iOS requires.
let signInUrl;
$('signin').onclick = () => task('steps', $('signin'), async () => {
  signInUrl = (await api('/auth/start', { method: 'POST' })).url;
  $('signin-link').hidden = false;
  show('steps', '');
});
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(signInUrl); show('steps', 'Copied. Paste it into Safari.'); }
  catch { const a = el('a', 'Press and hold here to copy the link'); a.href = signInUrl; show('steps', a); }
};

$('wipe').onclick = () => {
  if (!confirm('Delete your Google token, backups and counters from the helper? This cannot be undone.')) return;
  task('wipe', $('wipe'), async () => { await api('/data', { method: 'DELETE' }); show('wipe', 'Deleted.', 'ok'); });
};

(async () => {
  $('install').hidden = navigator.standalone !== false;
  $('url').value = (await store.get('url')) || '';
  $('code').value = (await store.get('code')) || '';
  navigator.storage?.persist?.();
  await ui.start(api);
})();

// A new version downloads in the background, then takes over: at once if you've only just opened the app
// and aren't in the middle of something, otherwise when you tap Reload.
if ('serviceWorker' in navigator) {
  const workers = navigator.serviceWorker;
  const firstVisit = !workers.controller;
  workers.addEventListener('controllerchange', () => {
    if (firstVisit) return;
    const busy = document.querySelector('dialog[open]') || document.activeElement?.matches('input, select');
    if (performance.now() < 15000 && !busy) location.reload(); else ui.updateReady();
  });
  workers.register('sw.js').then((reg) => document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); })).catch(() => {});
}
