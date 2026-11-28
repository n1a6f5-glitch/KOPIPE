// core/engine-bridge.js – Offloads importScript/exportScript to an ES Module Web Worker when available,
// with automatic, transparent fallback to main-thread execution (Node.js, tests, CLI, or unsupported browsers).
import { importScript as mainImportScript, exportScript as mainExportScript } from './engines/index.js';

let worker = null;
let workerFailed = false;
let reqSeq = 1;
const pending = new Map();

function canUseWorker() {
  if (workerFailed) return false;
  return typeof globalThis.Worker === 'function' && typeof globalThis.window !== 'undefined';
}

function failAllPending(reason) {
  for (const [, p] of pending) p.reject(reason);
  pending.clear();
}

function getWorker() {
  if (!canUseWorker()) return null;
  if (worker) return worker;
  try {
    const url = new URL('./engine-worker.js', import.meta.url);
    const w = new Worker(url, { type: 'module' });
    w.onmessage = (ev) => {
      const msg = ev.data || {};
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg);
      } else {
        const err = new Error((msg.error && msg.error.message) || 'Worker operation failed');
        if (msg.error && msg.error.notVntp) err.notVntp = true;
        entry.reject(err);
      }
    };
    w.onerror = () => {
      workerFailed = true;
      try { w.terminate(); } catch (e) { /* ignore */ }
      if (worker === w) worker = null;
      failAllPending(new Error('WORKER_UNAVAILABLE'));
    };
    worker = w;
    return w;
  } catch (e) {
    workerFailed = true;
    return null;
  }
}

function callWorker(op, payload) {
  const w = getWorker();
  if (!w) return Promise.reject(new Error('WORKER_UNAVAILABLE'));
  return new Promise((resolve, reject) => {
    const id = reqSeq++;
    pending.set(id, { resolve, reject });
    try {
      w.postMessage({ id, op, payload });
    } catch (err) {
      pending.delete(id);
      reject(err);
    }
  });
}

function mergeLogEntries(targetLog, entries) {
  if (!targetLog || !Array.isArray(entries) || !entries.length) return;
  if (Array.isArray(targetLog.entries)) {
    for (const e of entries) targetLog.entries.push(e);
  }
}

function sanitizeOpts(opts) {
  const clean = {};
  if (!opts || typeof opts !== 'object') return clean;
  for (const [k, v] of Object.entries(opts)) {
    if (k === 'log' || k === 'onRepackMeta' || k === 'signal' || k === 'onProgress') continue;
    if (typeof v === 'function') continue;
    clean[k] = v;
  }
  return clean;
}

export async function runImportScript(name, bytes, opts = {}) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (canUseWorker()) {
    const log = opts && opts.log;
    try {
      const res = await callWorker('import', {
        name,
        bytes: u8,
        opts: sanitizeOpts(opts),
        wantLog: !!log,
        logMeta: (log && log.meta) || {}
      });
      mergeLogEntries(log, res.logEntries);
      return res.result;
    } catch (err) {
      if (err && err.message !== 'WORKER_UNAVAILABLE') throw err;
      // Fall back transparently to main-thread execution
    }
  }
  return mainImportScript(name, u8, opts);
}

export async function runExportScript(fileObj, trans, opts = {}) {
  if (canUseWorker()) {
    const log = opts && opts.log;
    const onRepackMeta = opts && opts.onRepackMeta;
    try {
      const res = await callWorker('export', {
        fileObj,
        trans,
        opts: sanitizeOpts(opts),
        wantLog: !!log,
        logMeta: (log && log.meta) || {}
      });
      mergeLogEntries(log, res.logEntries);
      if (typeof onRepackMeta === 'function' && res.repackMeta) onRepackMeta(res.repackMeta);
      return res.bytes;
    } catch (err) {
      if (err && err.message !== 'WORKER_UNAVAILABLE') throw err;
      // Fall back transparently to main-thread execution
    }
  }
  return mainExportScript(fileObj, trans, opts);
}

export function isWorkerActive() {
  return !!worker && !workerFailed;
}
