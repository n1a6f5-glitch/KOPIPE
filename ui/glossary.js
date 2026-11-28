// ui/glossary.js – 04 GLOSSARY (Dictionary, Speaker Scanner & VNDB Character Import).
import * as P from '../core/project.js';
import { fetchVndb } from '../core/vndb.js';
import { h, toast, toastError, withBusy } from './dom.js';
import { ctx, markQcDirty, refreshHeader } from './state.js';

const glsToText = g => Object.entries(g || {}).map(([k, x]) => k + '=' + x).join('\n');
const textToGls = t => {
  const g = {};
  for (const l of t.split('\n')) {
    const i = l.indexOf('=');
    if (i > 0 && l.slice(0, i).trim()) g[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  }
  return g;
};

export async function renderKamus(v) {
  const ta = h('textarea', { rows: 12, placeholder: 'source=translation (one per line)\n太郎=Taro' });
  ta.value = glsToText(ctx.proj.glossary);
  const info = h('div', { class: 'dim' });

  const saveCore = async () => {
    ctx.proj.glossary = textToGls(ta.value);
    await P.setGlossary(ctx.store, ctx.proj.id, ctx.proj.glossary);
    markQcDirty();
    ctx.proj = await ctx.store.get('projects', ctx.proj.id);
  };

  const saveBtn = h('button', { class: 'pri' }, 'Save');
  const reapply = h('button', {}, 'Save & Apply to Untranslated Lines');
  const scan = h('button', {}, 'Scan Speaker Names');
  const vn = h('input', { class: 'vndb-inp', placeholder: 'VNDB ID (e.g. v17 or 17)' });
  const fetchBtn = h('button', {}, 'Fetch from VNDB');

  saveBtn.onclick = () => withBusy(saveBtn, 'Saving...', async () => {
    info.className = 'dim';
    try {
      await saveCore();
      toast('Glossary saved');
    } catch (e) {
      info.className = 'err';
      info.textContent = 'Save failed: ' + e.message;
      toastError('Save glossary failed: ' + e.message);
      console.error(e);
    }
  }, { disableAll: [reapply] });

  reapply.onclick = () => withBusy(reapply, 'Applying...', async () => {
    info.className = 'dim';
    info.textContent = 'Applying glossary to untranslated lines...';
    try {
      await saveCore();
      const n = await P.reapplyGlossary(ctx.store, ctx.proj.id);
      markQcDirty();
      await refreshHeader();
      info.textContent = `Glossary saved and applied (${n} untranslated lines updated).`;
      toast(`Updated ${n} untranslated lines`);
    } catch (e) {
      info.className = 'err';
      info.textContent = 'Apply failed: ' + e.message;
      toastError('Reapply glossary failed: ' + e.message);
      console.error(e);
    }
  }, { disableAll: [saveBtn, scan, fetchBtn] });

  scan.onclick = () => withBusy(scan, 'Scanning...', async () => {
    info.className = 'dim';
    try {
      const names = await P.scanSpeakerNames(ctx.store, ctx.proj.id);
      const g = textToGls(ta.value);
      let n = 0;
      for (const x of names) if (!(x in g)) { g[x] = ''; n++; }
      ta.value = glsToText(g);
      info.textContent = `${names.length} speaker names · ${n} added.`;
    } catch (e) {
      info.className = 'err';
      info.textContent = 'Scan failed: ' + e.message;
      toastError('Scan speaker names failed: ' + e.message);
      console.error(e);
    }
  });

  fetchBtn.onclick = () => withBusy(fetchBtn, 'Fetching...', async () => {
    const id = vn.value.replace(/[^0-9]/g, '');
    if (!id) return toast('Enter a VNDB ID first');
    info.className = 'dim';
    info.textContent = 'Fetching characters from VNDB...';
    try {
      const chars = await fetchVndb(id);
      ctx.proj.glossary = textToGls(ta.value);
      const r = await P.vndbGlossaryDraft(ctx.store, ctx.proj.id, chars);
      ta.value = glsToText(r.draft);
      info.className = 'dim';
      info.textContent = `${chars.length} VNDB characters · ${r.matched}/${r.total} speaker names matched` + (r.ambiguous.length ? ` · ambiguous: ${r.ambiguous.join(', ')}` : '') + ' — review and click Save.';
    } catch (e) {
      info.textContent = 'Failed: ' + e.message;
      info.className = 'err';
      toastError('VNDB fetch failed: ' + e.message);
    }
  });

  v.append(
    h('div', { class: 'panel-card' },
      h('div', { class: 'panel-head' }, h('b', {}, 'DICTIONARY // GLOSSARY & CHARACTER NAMES')),
      h('p', { class: 'dim', style: 'margin-top:0' }, 'Glossary terms are automatically substituted in untranslated JP source lines and verified during QC.'),
      ta,
      h('div', { class: 'row', style: 'margin-top:10px' }, saveBtn, reapply, scan),
      h('div', { class: 'row', style: 'margin-bottom:0' }, vn, fetchBtn),
      info
    )
  );
}
