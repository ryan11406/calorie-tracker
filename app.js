import * as store from './store.js';
import { validBarcode, helperUrl } from './food.js';
import { scanFile, scanLive, shrink } from './scanner.js';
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
  const slow = ['/recipe', '/photo', '/label', '/describe'].includes(path);
  const lost = (e) => new Error(navigator.onLine === false ? 'You’re offline. Try again when you have a connection.'
    : e.name === 'TimeoutError' ? 'That took too long. Try again in a minute.'
      : slow ? 'The connection to your helper dropped partway. Keep the app open and try again.'
        : 'Could not reach the helper. Check your connection and the address.');
  let res;
  let data;
  try {
    res = await fetch(url + path, { ...options, headers: { Authorization: `Bearer ${code}`, ...options.headers }, signal: AbortSignal.timeout(slow ? 150000 : 45000) });
    data = await res.json().catch((e) => { if (e.name === 'SyntaxError') return {}; throw e; });
  } catch (e) { throw lost(e); }
  // A slow answer starts before its outcome is known, so an error can arrive inside it.
  if (res.ok && data.error) throw new Error(data.error);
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
  const missing = Object.entries(ready).filter(([, ok]) => !ok).map(([k]) => (k === 'nearby' ? 'nearby (optional)' : k));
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

// ---- Barcode screen: opens on the camera, with a flash and a box to type the number ----
const scanView = $('scan-view');
let stopCamera;
let session = 0;
function closeCamera() {
  session += 1;
  stopCamera?.();
  stopCamera = null;
  $('flash').hidden = true;
  $('flash').setAttribute('aria-pressed', 'false');
}
function scanMode(typing) {
  $('scan-live').hidden = typing;
  $('scan-type').hidden = !typing;
  $('scan-swap').textContent = typing ? 'Use camera' : 'Type barcode';
}
async function openCamera() {
  closeCamera();
  scanMode(false);
  const mine = session;
  show('barcode', 'Starting camera…');
  try {
    const stop = await scanLive($('camera'), (code) => { closeCamera(); lookUp(code); }, () => { closeCamera(); typeInstead('Scanning failed. Type the number instead.'); });
    // Closed or switched while the camera was starting.
    if (mine !== session) { stop(); return; }
    stopCamera = stop;
    $('flash').hidden = !stop.flash;
    show('barcode', 'Place the barcode in the frame');
  } catch {
    if (mine === session) typeInstead('Couldn’t open the camera. Allow camera access, or type the number.');
  }
}
function typeInstead(message = '') {
  closeCamera();
  scanMode(true);
  show('barcode', message, message ? 'bad' : undefined);
}
document.querySelector('[data-tool=barcode]').onclick = () => {
  ui.openTool(null);
  $('digits').value = '';
  scanView.showModal();
  openCamera();
};
$('scan-close').onclick = () => scanView.close();
scanView.onclose = closeCamera;
// Focus has to happen inside the tap, or iOS won't open the number pad.
$('scan-swap').onclick = () => { if ($('scan-type').hidden) { typeInstead(); $('digits').focus(); } else openCamera(); };
$('flash').onclick = async () => {
  const on = $('flash').getAttribute('aria-pressed') !== 'true';
  try { await stopCamera.flash(on); $('flash').setAttribute('aria-pressed', String(on)); } catch { show('barcode', 'The flash isn’t available right now.'); }
};
document.addEventListener('visibilitychange', () => {
  if (!scanView.open || $('scan-live').hidden) return;
  if (document.hidden) closeCamera(); else openCamera();
});

async function lookUp(code) {
  $('digits').value = code;
  scanMode(true);
  await task('barcode', $('lookup'), async () => {
    if (!validBarcode(code)) throw new Error('That number fails the barcode check. Scan again or retype it.');
    const open = (food) => { scanView.close(); ui.addFood(food); };
    // A product already saved on the phone works with no signal.
    const saved = (await store.all('foods')).find((f) => f.id === 'off-' + code);
    if (saved) { open(saved); return; }
    const data = await api('/barcode/' + code);
    if (!scanView.open) return;
    const food = data.found ? fromOpenFoodFacts(code, data.product) : null;
    if (!food || food.nutrients.kcal === undefined) {
      const file = Object.assign(el('input'), { type: 'file', accept: 'image/*', hidden: true });
      file.onchange = () => { if (file.files[0]) { scanView.close(); ui.newFood('off-' + code, file.files[0]); } };
      const photo = Object.assign(el('label', 'Take a photo of the label'), { className: 'button' });
      photo.append(file);
      const type = Object.assign(el('button', 'Type it in'), { className: 'quiet', onclick: () => { scanView.close(); ui.newFood('off-' + code); } });
      show('barcode', [el('p', food ? 'Found it, but Open Food Facts lists no calories.' : 'This one isn’t in Open Food Facts.'), photo, type]);
      return;
    }
    await store.put('foods', food);
    open(food);
  });
}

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

$('meal').onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  task('photo', null, async () => {
    const image = await shrink(file);
    // A smaller copy to keep with what you log, and a tiny one for the diary list.
    const keep = { image: await shrink(file, 900, 0.7), thumb: await shrink(file, 132, 0.7) };
    const data = await api('/photo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image }) });
    show('photo', 'Matching foods…');
    const count = await ui.fromPhoto(data, keep);
    show('photo', count ? 'On your plate. Check the amounts, then log it.' : 'No food found in that photo.', 'ok');
  });
};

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
    const busy = document.querySelector('dialog[open]') || document.activeElement?.matches('input, select, textarea');
    if (performance.now() < 15000 && !busy) location.reload(); else ui.updateReady();
  });
  workers.register('sw.js').then((reg) => document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); })).catch(() => {});
}
