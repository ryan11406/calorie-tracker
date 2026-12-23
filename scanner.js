// Barcode decoding, fetched only when first used.
const LIB = 'https://cdn.jsdelivr.net/npm/zxing-wasm@3.1.9/dist';
const OPTIONS = { formats: ['EAN13', 'UPCA', 'UPCE', 'EAN8'], tryHarder: true, maxNumberOfSymbols: 1 };
let lib;

const load = () => lib || (lib = import(`${LIB}/es/reader/index.js`).then(async (m) => {
  await m.prepareZXingModule({ overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? `${LIB}/reader/zxing_reader.wasm` : prefix + path) }, fireImmediately: true });
  return m;
}).catch((e) => { lib = null; throw e; }));

async function decode(source, width, height) {
  const scale = Math.min(1, 1600 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const [hit] = await (await load()).readBarcodes(ctx.getImageData(0, 0, canvas.width, canvas.height), OPTIONS);
  return hit?.text || null;
}

export async function scanFile(file) {
  const bitmap = await createImageBitmap(file);
  try { return await decode(bitmap, bitmap.width, bitmap.height); } finally { bitmap.close(); }
}

// Returns a stop function. A new video element each time avoids an iOS 27 preview-size bug.
export async function scanLive(box, onCode, onError) {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  let live = true;
  const [track] = stream.getVideoTracks();
  const stop = () => { live = false; stream.getTracks().forEach((t) => t.stop()); video.remove(); };
  try {
    video.srcObject = stream;
    box.replaceChildren(video);
    await video.play();
    await load();
  } catch (e) { stop(); throw e; }
  const tick = async () => {
    if (!live) return;
    try {
      const code = video.videoWidth ? await decode(video, video.videoWidth, video.videoHeight) : null;
      if (live && code) { stop(); onCode(code); return; }
    } catch (e) { stop(); onError(e); return; }
    setTimeout(tick, 200);
  };
  tick();
  // iPhones report the light through capabilities. What it was set to is tracked by the caller, since iOS misreports it.
  stop.flash = track.getCapabilities?.().torch ? (on) => track.applyConstraints({ advanced: [{ torch: on }] }) : null;
  return stop;
}

// Redrawing through a canvas shrinks the photo and drops location and other metadata.
export async function shrink(file, size = 1024, quality = 0.8) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', quality).split(',')[1];
}
