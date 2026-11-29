// VIEN TOOL – Visual Novel Archive & Script Workbench. Vanilla ES Modules, zero bundler.
// All data lives in IndexedDB (core/db.js) via core/project.js; heavy parse/repack runs in core/engine-worker.js.
import { createStore } from './core/db.js';
import { $, lsGet, toast } from './ui/dom.js';
import { ctx, S, applyUiMode, applyBgConfig, registerRoutes, openProject, render } from './ui/state.js';
import { renderHome } from './ui/home.js';
import { renderExtractor } from './ui/extractor.js';
import { renderEdit } from './ui/backlog.js';
import { renderBatch } from './ui/batch.js';
import { renderQc } from './ui/qc.js';
import { renderKamus } from './ui/glossary.js';
import { renderFiles } from './ui/archive.js';
import { renderSettings } from './ui/config.js';

document.documentElement.setAttribute('data-theme', S.theme);
applyUiMode(S.uiMode);
applyBgConfig();

registerRoutes({
  home: renderHome,
  extract: renderExtractor,
  edit: renderEdit,
  batch: renderBatch,
  qc: renderQc,
  kamus: renderKamus,
  files: renderFiles,
  set: renderSettings
});

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  ctx.installEvt = e;
  if (ctx.store && !ctx.proj) render();
});

$('#crumb').onclick = () => openProject(null);

(async () => {
  ctx.store = await createStore();
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  } catch (e) { /* ignore */ }

  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !reloading) { reloading = true; location.reload(); }
    });
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(reg => {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
      ctx.swReg = reg;
      const offer = w => {
        const btn = $('#upd');
        btn.hidden = false;
        btn.textContent = 'UPDATE';
        btn.onclick = () => {
          btn.disabled = true;
          btn.textContent = 'RELOADING...';
          toast('Updating VIEN TOOL...');
          try { w.postMessage('SKIP_WAITING'); } catch (e) { /* ignore */ }
          setTimeout(() => { if (!reloading) { reloading = true; location.reload(); } }, 600);
        };
      };
      if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        if (w) w.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) {
            toast('Update available — click UPDATE in the top-right corner');
            offer(w);
          }
        });
      });
    }).catch(() => {});
  }

  await openProject(lsGet('vien.pid') || null);
})();
