// ui/dom.js – Minimal DOM helpers, localStorage wrappers, toast notifications, clipboard/download, busy guards, and progress bars.

export const $ = s => document.querySelector(s);

export const h = (tag, props = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of kids.flat()) {
    if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
  }
  return el;
};

export const lsGet = k => {
  try {
    const v = localStorage.getItem(k);
    if (v !== null) return v;
    if (k.startsWith('vien.')) return localStorage.getItem('kopipe.' + k.slice(5));
    return null;
  } catch (e) { return null; }
};
export const lsSet = (k, v) => { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } };

let toastT;
export const toast = (m, { error = false, duration = 2600 } = {}) => {
  const t = $('#toast');
  if (!t) return;
  t.textContent = m;
  t.classList.toggle('err-toast', !!error);
  t.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('on'), error ? Math.max(duration, 4200) : duration);
};

export const toastError = (m) => toast(m, { error: true, duration: 4500 });

export const download = (name, bytesOrBlob, type = 'application/octet-stream') => {
  const blob = bytesOrBlob instanceof Blob ? bytesOrBlob : new Blob([bytesOrBlob], { type });
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
};

export const copyText = async (txt) => {
  try { await navigator.clipboard.writeText(txt); return true; } catch (e) {
    const ta = h('textarea', { value: txt, style: 'position:fixed;opacity:0' });
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e2) { /* ignore */ }
    ta.remove();
    return ok;
  }
};

export async function withBusy(btn, busyLabel, fn, { disableAll = [] } = {}) {
  if (btn && btn.dataset.busy === '1') return;
  const targets = [btn, ...disableAll].filter(Boolean);
  const prevState = targets.map(el => ({ el, disabled: el.disabled }));
  const prevText = btn ? btn.textContent : '';
  if (btn) btn.dataset.busy = '1';
  for (const el of targets) el.disabled = true;
  if (btn && busyLabel) btn.textContent = busyLabel;
  try {
    return await fn();
  } finally {
    if (btn) {
      delete btn.dataset.busy;
      if (busyLabel && document.contains(btn)) btn.textContent = prevText;
    }
    for (const item of prevState) {
      if (document.contains(item.el)) item.el.disabled = item.disabled;
    }
  }
}

export function createProgressBox(holder, initialLabel = 'Processing...', { cancelable = false, onCancel } = {}) {
  const lbl = h('span', { class: 'dim' }, initialLabel);
  const barInner = h('i', { style: 'width:0%' });
  const meter = h('div', { class: 'meter indet', style: 'width:100%' }, barInner);
  const cancelBtn = cancelable ? h('button', { class: 'sm danger', onclick: () => { if (onCancel) onCancel(); } }, 'Cancel') : null;
  const box = h('div', { class: 'prog-box' },
    h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:6px' }, lbl, cancelBtn),
    meter
  );
  if (holder) holder.replaceChildren(box);
  return {
    el: box,
    update(pct, text) {
      meter.classList.remove('indet');
      const clamped = Math.max(0, Math.min(100, Math.round(pct || 0)));
      barInner.style.width = clamped + '%';
      if (text !== undefined) lbl.textContent = text;
    },
    setIndeterminate(text) {
      meter.classList.add('indet');
      if (text !== undefined) lbl.textContent = text;
    },
    clear() {
      if (holder && holder.contains(box)) holder.replaceChildren();
    }
  };
}
