// ui/batch.js – 02 BATCH (Export Batch to AI + Apply AI Translation).
import * as P from '../core/project.js';
import { h, toast, toastError, copyText, withBusy } from './dom.js';
import {
  ctx, S, markQcDirty, sanitizeScope, computeScopeStats,
  refreshHeader, render, buildScopePicker
} from './state.js';

export async function renderBatch(v) {
  const s = ctx.proj.stats || await P.stats(ctx.store, ctx.proj.id);
  if (!s.total) {
    v.append(h('p', { class: 'dim' }, 'No script lines yet. Import files first in 05 ARCHIVE.'));
    return;
  }
  let files = await P.listFiles(ctx.store, ctx.proj.id);
  sanitizeScope(files);

  const scopeField = h('div', { class: 'field' });
  const mountScopeField = () => {
    scopeField.replaceChildren(h('span', {}, 'Scope'), ...buildScopePicker(files, () => render()));
  };
  mountScopeField();

  const rfids = P.resolveScopeFids(files, { fid: S.fid, folder: S.folder });
  const todo = await P.firstEntry(ctx.store, ctx.proj.id, {
    fid: rfids && rfids.length === 1 ? rfids[0] : undefined,
    fids: rfids && rfids.length > 1 ? rfids : undefined,
    status: 'todo'
  });

  const savedBatchSize = ctx.proj.settings.batchSize || 100;
  const startGid = S.batchFrom != null ? S.batchFrom : (todo ? todo.gid : 1);
  const from = h('input', {
    type: 'number',
    min: 1,
    value: startGid,
    onchange: () => { S.batchFrom = +from.value || 1; }
  });
  const count = h('input', {
    type: 'number',
    min: 1,
    max: 5000,
    value: savedBatchSize,
    onchange: () => {
      const val = Math.max(1, +count.value || 100);
      ctx.proj.settings.batchSize = val;
      ctx.store.put('projects', ctx.proj);
    }
  });

  const only = h('select', { onchange: () => { S.batchStatus = only.value; } });
  const populateBatchStatus = (stObj) => {
    const cur = stObj || { total: 0, todo: 0, draft: 0, done: 0, flag: 0 };
    only.replaceChildren(...[
      ['todo', `Untranslated (${cur.todo || 0})`],
      ['draft', `Draft (${cur.draft || 0})`],
      ['flag', `Flagged (${cur.flag || 0})`],
      ['done', `Done (${cur.done || 0})`],
      ['', `All Lines (${cur.total || 0})`]
    ].map(([k, l]) => h('option', { value: k, selected: S.batchStatus === k }, l)));
  };
  populateBatchStatus(computeScopeStats(files, rfids));

  const tagModeSel = h('select', {}, [
    ['keep', 'Keep <T#> & <BR> tags (Default)'],
    ['edge', 'Strip edge <T#> tags only'],
    ['clean', 'Hide all <T#> tags & reattach automatically']
  ].map(([k, l]) => h('option', { value: k, selected: (ctx.proj.settings.tagMode || 'keep') === k }, l)));

  const curPromptLang = ctx.proj.settings.promptLang || 'en';
  const promptSel = h('select', {}, [
    ['en', 'English (Default)'],
    ['id', 'Indonesian (Default)'],
    ['custom', 'Custom Prompt'],
    ['none', 'No Prompt (Script Only)']
  ].map(([k, l]) => h('option', { value: k, selected: curPromptLang === k }, l)));

  const promptTa = h('textarea', {
    rows: 8,
    readonly: curPromptLang !== 'custom',
    style: 'margin-top:6px;font-size:12.5px',
    value: curPromptLang === 'custom'
      ? (ctx.proj.settings.customPrompt || P.DEFAULT_PROMPTS.en)
      : (P.DEFAULT_PROMPTS[curPromptLang] || P.DEFAULT_PROMPTS.en)
  });
  const promptBox = h('div', { class: 'prog-box', hidden: true, style: 'margin-bottom:10px' },
    h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:4px' },
      h('b', { style: 'font-size:12px;font-family:var(--mono)' }, 'TRANSLATION PROMPT'),
      h('div', { class: 'row', style: 'margin:0' },
        h('button', { class: 'sm', onclick: () => { promptTa.value = P.DEFAULT_PROMPTS.en; promptSel.value = 'en'; promptTa.readOnly = true; ctx.proj.settings.promptLang = 'en'; ctx.store.put('projects', ctx.proj); } }, 'Reset EN'),
        h('button', { class: 'sm', onclick: () => { promptTa.value = P.DEFAULT_PROMPTS.id; promptSel.value = 'id'; promptTa.readOnly = true; ctx.proj.settings.promptLang = 'id'; ctx.store.put('projects', ctx.proj); } }, 'Reset ID')
      )
    ),
    promptTa
  );
  promptSel.onchange = () => {
    const vSel = promptSel.value;
    promptTa.readOnly = vSel !== 'custom';
    if (vSel === 'en' || vSel === 'id') promptTa.value = P.DEFAULT_PROMPTS[vSel];
    else if (vSel === 'custom') { promptBox.hidden = false; if (!promptTa.value.trim()) promptTa.value = ctx.proj.settings.customPrompt || P.DEFAULT_PROMPTS.en; }
    ctx.proj.settings.promptLang = vSel;
    ctx.store.put('projects', ctx.proj);
  };

  const out = h('textarea', { rows: 9, readonly: true, placeholder: 'Click "Generate & Copy" to build the batch with prompt and copy it to your clipboard.' });
  const info = h('span', { class: 'badge' }, 'READY');
  let lastRawBatch = '', lastExportedEndGid = null;

  const make = async (includePrompt = true, advanceNext = false) => {
    try {
      if (advanceNext) {
        const step = Math.max(1, +count.value || 100);
        const nextStart = lastExportedEndGid ? (lastExportedEndGid + 1) : ((+from.value || 1) + step);
        from.value = nextStart;
        S.batchFrom = nextStart;
      }
      const pLang = includePrompt ? promptSel.value : 'none';
      const tMode = tagModeSel.value;
      const bCount = Math.max(1, +count.value || 100);
      const bFrom = Math.max(1, +from.value || 1);
      S.batchFrom = bFrom;
      S.batchStatus = only.value;
      ctx.proj.settings.batchSize = bCount;
      ctx.proj.settings.tagMode = tMode;
      ctx.proj.settings.promptLang = promptSel.value;
      if (promptSel.value === 'custom') ctx.proj.settings.customPrompt = promptTa.value;
      await ctx.store.put('projects', ctx.proj);

      const b = await P.exportBatch(ctx.store, ctx.proj.id, {
        from: bFrom,
        count: bCount,
        onlyStatus: only.value,
        fmt: ctx.proj.settings.fmt || 'v25b',
        tagless: tMode === 'edge',
        stripAllTags: tMode === 'clean',
        fid: S.fid || undefined,
        folder: S.folder || undefined,
        promptLang: pLang,
        customPrompt: promptTa.value
      });
      lastRawBatch = b.rawText;
      if (b.lastGid) lastExportedEndGid = b.lastGid;
      out.value = b.text;
      info.textContent = b.count ? `${b.count} LINES · #${b.firstGid}–#${b.lastGid}` : 'NO MATCH';
      if (b.count && (await copyText(b.text))) {
        toast(pLang === 'none' ? `Copied ${b.count} script lines` : `Copied Prompt (${pLang.toUpperCase()}) + ${b.count} lines`);
      }
    } catch (err) {
      toastError('Batch export failed: ' + err.message);
      console.error(err);
    }
  };

  const inp = h('textarea', { rows: 9, placeholder: 'Paste translated lines from AI here (Markdown code blocks and headers are stripped automatically).' });
  const res = h('div');
  const lastUndoLbl = h('span', { class: 'dim', style: 'font-family:var(--mono)' }, '');
  const undoSlot = h('span', { style: 'display:inline-flex' });

  const syncBatchMeta = async () => {
    ctx.proj = await ctx.store.get('projects', ctx.proj.id);
    await refreshHeader();
    files = await P.listFiles(ctx.store, ctx.proj.id);
    mountScopeField();
    const curRfids = P.resolveScopeFids(files, { fid: S.fid, folder: S.folder });
    populateBatchStatus(computeScopeStats(files, curRfids));
    lastUndoLbl.textContent = ctx.proj && ctx.proj.lastUndo ? ('LAST: ' + new Date(ctx.proj.lastUndo.ts).toLocaleTimeString()) : '';
    undoSlot.replaceChildren(ctx.proj && ctx.proj.lastUndo ? makeUndoBtn() : '');
  };

  const makeUndoBtn = () => {
    const b = h('button', {
      class: 'sm danger',
      onclick: () => withBusy(b, 'Reverting...', async () => {
        try {
          const n = await P.undoApply(ctx.store, ctx.proj.id);
          markQcDirty();
          await syncBatchMeta();
          toast(`Reverted ${n} lines`);
          res.replaceChildren(h('div', { class: 'dim' }, `Reverted ${n} lines.`));
        } catch (err) {
          toastError('Undo failed: ' + err.message);
          console.error(err);
        }
      })
    }, 'Undo Last Apply');
    return b;
  };
  lastUndoLbl.textContent = ctx.proj && ctx.proj.lastUndo ? ('LAST: ' + new Date(ctx.proj.lastUndo.ts).toLocaleTimeString()) : '';
  if (ctx.proj && ctx.proj.lastUndo) undoSlot.append(makeUndoBtn());

  const applyText = async (txtToApply) => {
    if (!txtToApply || !txtToApply.trim()) return toast('Paste translated lines first');
    try {
      const r = await P.applyBatch(ctx.store, ctx.proj.id, txtToApply);
      markQcDirty();
      await syncBatchMeta();
      const curRfids = P.resolveScopeFids(files, { fid: S.fid, folder: S.folder });
      const nextTodo = await P.firstEntry(ctx.store, ctx.proj.id, {
        fid: curRfids && curRfids.length === 1 ? curRfids[0] : undefined,
        fids: curRfids && curRfids.length > 1 ? curRfids : undefined,
        status: 'todo'
      });
      if (nextTodo) {
        S.batchFrom = nextTodo.gid;
        from.value = nextTodo.gid;
      }
      res.replaceChildren(
        h('div', { class: 'ok', style: 'margin-top:8px;font-weight:600' }, `${r.applied} lines applied` + (r.fixed ? ` (${r.fixed} tags auto-fixed)` : '') + (r.flagged ? ` · ${r.flagged} flagged` : '')),
        r.unknown.length ? h('div', { class: 'warn' }, `Unknown IDs: ${r.unknown.slice(0, 12).join(', ')}${r.unknown.length > 12 ? ' ...' : ''}`) : null,
        r.unreadable.length ? h('div', { class: 'warn' }, `${r.unreadable.length} unreadable lines`) : null
      );
      if (r.applied) { inp.value = ''; toast(`Applied ${r.applied} lines`); }
    } catch (err) {
      toastError('Apply failed: ' + err.message);
      console.error(err);
    }
  };

  const genBtn = h('button', { class: 'pri', onclick: () => withBusy(genBtn, 'Generating...', () => make(true, false)) }, 'Generate & Copy');
  const nextBatchBtn = h('button', { title: 'Advance From Line (#ID) to the next batch and copy immediately (for parallel multi-tab AI translation)', onclick: () => withBusy(nextBatchBtn, 'Generating...', () => make(true, true)) }, 'Next Batch & Copy >>');
  const applyBtn = h('button', { class: 'pri', onclick: () => withBusy(applyBtn, 'Applying...', () => applyText(inp.value)) }, 'Apply');
  const pasteApplyBtn = h('button', {
    onclick: () => withBusy(pasteApplyBtn, 'Applying...', async () => {
      try {
        const clip = await navigator.clipboard.readText();
        inp.value = clip;
        await applyText(clip);
      } catch (e) { toast('Clipboard permission denied — paste manually then click Apply'); }
    })
  }, 'Paste & Apply');

  v.append(
    h('div', { class: 'panel-card' },
      h('div', { class: 'panel-head' },
        h('b', {}, '01 // EXPORT BATCH TO AI'),
        info
      ),
      h('div', { class: 'form-grid' },
        scopeField,
        h('div', { class: 'field' }, h('span', {}, 'Status Filter'), only),
        h('div', { class: 'field' }, h('span', {}, 'From Line (#ID)'), from),
        h('div', { class: 'field' }, h('span', {}, 'Batch Size'), count),
        h('div', { class: 'field' }, h('span', {}, 'Prompt'), promptSel),
        h('div', { class: 'field' }, h('span', {}, 'Tag Mode'), tagModeSel)
      ),
      h('div', { class: 'row' },
        genBtn,
        nextBatchBtn,
        h('button', { class: 'sm', onclick: async () => {
          if (!lastRawBatch) await make(false);
          else { out.value = lastRawBatch; if (await copyText(lastRawBatch)) toast('Copied script lines only'); }
        } }, 'Copy Script Only'),
        h('button', { class: 'sm', onclick: () => { promptBox.hidden = !promptBox.hidden; } }, 'View / Edit Prompt')
      ),
      out,
      promptBox
    ),
    h('div', { class: 'panel-card' },
      h('div', { class: 'panel-head' },
        h('b', {}, '02 // APPLY AI TRANSLATION'),
        lastUndoLbl
      ),
      inp,
      h('div', { class: 'row', style: 'margin-top:10px;margin-bottom:0' },
        applyBtn,
        pasteApplyBtn,
        h('button', { class: 'sm', onclick: async () => {
          try { inp.value = await navigator.clipboard.readText(); toast('Pasted from clipboard'); } catch (e) { toast('Clipboard permission denied'); }
        } }, 'Paste'),
        undoSlot
      ),
      res
    )
  );
}
