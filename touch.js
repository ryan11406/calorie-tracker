// Finger gestures: swipe a food away, swipe between days, and pull a sheet down to close it.
const still = matchMedia('(prefers-reduced-motion: reduce)');

// Swipe a row left to delete it. Everything a swipe does also has a button.
export function swipeRows(root, onDelete) {
  let row = null;
  let from;
  let dx = 0;
  let moving = false;
  const reset = (node) => { node.style.transform = ''; node.parentElement.classList.remove('armed'); };
  root.addEventListener('touchstart', (e) => {
    row = e.touches.length === 1 ? e.target.closest('.swipe > .item') : null;
    if (!row) return;
    from = e.touches[0];
    dx = 0;
    moving = false;
  }, { passive: true });
  root.addEventListener('touchmove', (e) => {
    if (!row) return;
    const x = e.touches[0].clientX - from.clientX;
    const y = e.touches[0].clientY - from.clientY;
    if (!moving) {
      if (Math.abs(y) > 10 && Math.abs(y) > Math.abs(x)) { row = null; return; }
      if (x > -12) return;
      moving = true;
      row.style.transition = 'none';
    }
    e.preventDefault();
    dx = Math.min(0, x + 12);
    row.style.transform = `translateX(${dx}px)`;
    row.parentElement.classList.toggle('armed', dx < -row.offsetWidth * 0.35);
  }, { passive: false });
  const end = (e) => {
    if (!row) return;
    const node = row;
    row = null;
    if (!moving) return;
    // The lift would otherwise count as a tap and open the food.
    addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', stop, { capture: true }), 60);
    node.style.transition = '';
    if (e.type === 'touchend' && dx < -node.offsetWidth * 0.35) {
      node.style.transform = 'translateX(-105%)';
      setTimeout(() => onDelete(node.parentElement.dataset.id), still.matches ? 0 : 160);
    } else reset(node);
  };
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  root.addEventListener('touchend', end);
  root.addEventListener('touchcancel', end);
}

export function swipeDays(node, go) {
  let from = null;
  node.addEventListener('touchstart', (e) => { from = e.touches.length === 1 ? e.touches[0] : null; }, { passive: true });
  node.addEventListener('touchend', (e) => {
    if (!from) return;
    const x = e.changedTouches[0].clientX - from.clientX;
    const y = e.changedTouches[0].clientY - from.clientY;
    from = null;
    if (Math.abs(x) > 50 && Math.abs(x) > Math.abs(y) * 2) { if (e.cancelable) e.preventDefault(); go(x < 0 ? 1 : -1); }
  });
}

// Pull down on a sheet's top bar to close it, like any iPhone sheet.
export function pullToClose(box, close) {
  let from = null;
  let dy = 0;
  let at = 0;
  box.addEventListener('touchstart', (e) => {
    from = e.touches.length === 1 && !box.dataset.keep && e.target.closest('.sheet-top') ? e.touches[0].clientY : null;
    dy = 0;
    at = e.timeStamp;
  }, { passive: true });
  box.addEventListener('touchmove', (e) => {
    if (from === null) return;
    dy = Math.max(0, e.touches[0].clientY - from);
    if (dy < 4) return;
    e.preventDefault();
    box.style.transition = 'none';
    box.style.transform = `translateY(${dy}px)`;
  }, { passive: false });
  const end = (e) => {
    if (from === null) return;
    from = null;
    box.style.transition = '';
    box.style.transform = '';
    const fast = dy / Math.max(1, e.timeStamp - at) > 0.6;
    if (e.type === 'touchend' && (dy > 110 || (dy > 40 && fast))) close();
  };
  box.addEventListener('touchend', end);
  box.addEventListener('touchcancel', end);
}

// Keeps sheets and their buttons above the iPhone keyboard, which covers the page instead of resizing it.
export function keyboardRoom() {
  const view = window.visualViewport;
  if (!view) return;
  const fit = () => {
    const covered = innerHeight - view.height - view.offsetTop;
    const up = innerHeight - view.height > 120 && view.scale < 1.05;
    const { style } = document.documentElement;
    style.setProperty('--covered', up ? `${Math.max(0, Math.round(covered))}px` : '0px');
    style.setProperty('--seen', up ? `${Math.round(view.height)}px` : '100dvh');
    document.documentElement.classList.toggle('typing', up);
  };
  view.addEventListener('resize', fit);
  view.addEventListener('scroll', fit);
}
