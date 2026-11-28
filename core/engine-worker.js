// core/engine-worker.js – Dedicated ES Module Web Worker running heavy script parse/repack off the main thread.
import { importScript, exportScript } from './engines/index.js';
import { createLog } from './log.js';

self.onmessage = async (ev) => {
  const { id, op, payload } = ev.data || {};
  try {
    if (op === 'import') {
      const { name, bytes, opts = {}, wantLog = false, logMeta = {} } = payload;
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const log = wantLog ? createLog({ cap: 500, meta: logMeta }) : null;
      const ex = await importScript(name, u8, { ...opts, log });
      self.postMessage({
        id,
        ok: true,
        result: ex,
        logEntries: log ? log.entries : null
      });
      return;
    }

    if (op === 'export') {
      const { fileObj, trans, opts = {}, wantLog = false, logMeta = {} } = payload;
      const log = wantLog ? createLog({ cap: 500, meta: logMeta }) : null;
      let repackMeta = null;
      const bytes = await exportScript(fileObj, trans, {
        ...opts,
        log,
        onRepackMeta: (m) => { repackMeta = m; }
      });
      const outU8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const transfer = outU8.byteOffset === 0 && outU8.byteLength === outU8.buffer.byteLength
        ? [outU8.buffer]
        : [];
      self.postMessage({
        id,
        ok: true,
        bytes: outU8,
        repackMeta,
        logEntries: log ? log.entries : null
      }, transfer);
      return;
    }

    throw new Error('Unknown worker operation: ' + op);
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: {
        message: err && err.message ? err.message : String(err),
        notVntp: !!(err && err.notVntp)
      }
    });
  }
};
