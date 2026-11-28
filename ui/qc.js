// ui/qc.js – 03 QC (AI Translation Polish Batch + Cached Issue Scanner).
import * as P from '../core/project.js';
import { h, toast, toastError, copyText, withBusy } from './dom.js';
import {
  ctx, S, PAGE, QC_TYPE_LABEL,
  markQcDirty, sanitizeScope, refreshHeader, render, buildScopePicker
} from './state.js';
import { card } from './backlog.js';

export async function renderQc(v) {
  if (ctx.qcAbort) ctx.qcAbort.abort();
  const ac = new AbortController();
  ctx.qcAbort = ac;

  const files = await P.listFiles(ctx.store, ctx.proj.id);
  sanitizeScope(files);
  const scopeCtrls = buildScopePicker(files, () => { S.qcPage = 1; render(); });

  const savedBatchSize = ctx.proj.settings.batchSize || 100;
  const targetSel = h('select', { onchange: () => { S.qcTargetMode = targetSel.value; } }, [
    ['polish', 'All Translated Lines (Polish & Edit)'],
    ['draft', 'Draft Lines Only'],
    ['done', 'Done Lines Only'],
    ['issues', 'Flagged QC Issues Only']
  ].map(([k, l]) => h('option', { value: k, selected: S.qcTargetMode === k }, l)));

  const qcFromInp = h('input', {
    type: 'number',
    min: 1,
    value: S.qcFrom || 1,
    onchange: () => { S.qcFrom = Math.max(1, +qcFromInp.value || 1); }
  });
  const qcCountInp = h('input', {
    type: 'number',
    min: 1,
    max: 5000,
    value: savedBatchSize,
    onchange: () => {
      const val = Math.max(1, +qcCountInp.value || 100);
      ctx.proj.settings.batchSize = val;
      ctx.store.put('projects', ctx.proj);
    }
  });

  const curQcLang = ctx.proj.settings.qcPromptLang || 'en';
  const qcLangSel = h('select', {}, [
    ['en', 'English Polish Prompt'],
    ['id', 'Indonesian Polish Prompt'],
    ['custom', 'Custom Prompt']
  ].map(([k, l]) => h('option', { value: k, selected: curQcLang === k }, l)));

  const qcPromptTa = h('textarea', {
    rows: 6,
    readonly: curQcLang !== 'custom',
    style: 'margin-top:6px;font-size:12.5px',
    value: curQcLang === 'custom'
      ? (ctx.proj.settings.customQcPrompt || P.DEFAULT_QC_PROMPTS.en)
      : (P.DEFAULT_QC_PROMPTS[curQcLang] || P.DEFAULT_QC_PROMPTS.en)
  });
  const qcPromptBox = h('div', { class: 'prog-box', hidden: true },
    h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:4px' },
      h('b', { style: 'font-size:12px;font-family:var(--mono)' }, 'QC / POLISH PROMPT'),
      h('div', { class: 'row', style: 'margin:0' },
        h('button', { class: 'sm', onclick: () => { qcPromptTa.value = P.DEFAULT_QC_PROMPTS.en; qcLangSel.value = 'en'; qcPromptTa.readOnly = true; ctx.proj.settings.qcPromptLang = 'en'; ctx.store.put('projects', ctx.proj); } }, 'Reset EN'),
        h('button', { class: 'sm', onclick: () => { qcPromptTa.value = P.DEFAULT_QC_PROMPTS.id; qcLangSel.value = 'id'; qcPromptTa.readOnly = true; ctx.proj.settings.qcPromptLang = 'id'; ctx.store.put('projects', ctx.proj); } }, 'Reset ID')
      )
    ),
    qcPromptTa
  );
  qcLangSel.onchange = () => {
    const vSel = qcLangSel.value;
    qcPromptTa.readOnly = vSel !== 'custom';
    if (vSel === 'en' || vSel === 'id') qcPromptTa.value = P.DEFAULT_QC_PROMPTS[vSel];
    else { qcPromptBox.hidden = false; }
    ctx.proj.settings.qcPromptLang = vSel;
    ctx.store.put('projects', ctx.proj);
  };

  const qcOutTa = h('textarea', { rows: 6, readonly: true, hidden: true, style: 'margin-top:8px', placeholder: 'Generated QC / Polish batch will appear here.' });
  const qcPasteTa = h('textarea', { rows: 6, placeholder: 'Paste polished lines from AI here...' });
  const qcApplyBtn = h('button', { class: 'pri sm' }, 'Apply Polished Lines');
  const qcPasteApplyBtn = h('button', { class: 'sm' }, 'Paste & Apply');

  qcApplyBtn.onclick = () => withBusy(qcApplyBtn, 'Applying...', async () => {
    if (!qcPasteTa.value.trim()) return toast('Paste polished lines first');
    try {
      const r = await P.applyBatch(ctx.store, ctx.proj.id, qcPasteTa.value);
      markQcDirty();
      ctx.proj = await ctx.store.get('projects', ctx.proj.id);
      await refreshHeader();
      toast(`Applied ${r.applied} polished lines`);
      render();
    } catch (err) {
      toastError('Apply polished lines failed: ' + err.message);
      console.error(err);
    }
  }, { disableAll: [qcPasteApplyBtn] });

  qcPasteApplyBtn.onclick = () => withBusy(qcPasteApplyBtn, 'Applying...', async () => {
    try {
      const clip = await navigator.clipboard.readText();
      qcPasteTa.value = clip;
      const r = await P.applyBatch(ctx.store, ctx.proj.id, clip);
      markQcDirty();
      ctx.proj = await ctx.store.get('projects', ctx.proj.id);
      await refreshHeader();
      toast(`Applied ${r.applied} polished lines`);
      render();
    } catch (e) { toast('Clipboard permission denied — paste manually'); }
  }, { disableAll: [qcApplyBtn] });

  const qcApplyBox = h('div', { class: 'prog-box', hidden: true },
    qcPasteTa,
    h('div', { class: 'row', style: 'margin-top:8px;margin-bottom:0' },
      qcApplyBtn,
      qcPasteApplyBtn
    )
  );

  const qcBatchInfo = h('span', { class: 'badge' }, 'POLISH & QC');
  let currentRes = [];

  const qcGenBtn = h('button', { class: 'pri' }, 'Generate & Copy QC Batch');
  qcGenBtn.onclick = () => withBusy(qcGenBtn, 'Generating...', async () => {
    try {
      const bFrom = Math.max(1, +qcFromInp.value || 1);
      const bCount = Math.max(1, +qcCountInp.value || 100);
      S.qcFrom = bFrom;
      S.qcTargetMode = targetSel.value;
      ctx.proj.settings.batchSize = bCount;
      ctx.proj.settings.qcPromptLang = qcLangSel.value;
      if (qcLangSel.value === 'custom') ctx.proj.settings.customQcPrompt = qcPromptTa.value;
      await ctx.store.put('projects', ctx.proj);

      const qBatch = await P.exportQcBatch(ctx.store, ctx.proj.id, {
        fid: S.fid || undefined,
        folder: S.folder || undefined,
        from: bFrom,
        count: bCount,
        targetMode: targetSel.value,
        issueFilter: S.qcFilter,
        qcItems: targetSel.value === 'issues' ? currentRes : null,
        promptLang: qcLangSel.value,
        customPrompt: qcPromptTa.value,
        stripAllTags: false
      });
      if (!qBatch.count) return toast('No matching translated lines found');
      qcOutTa.hidden = false;
      qcOutTa.value = qBatch.text;
      qcBatchInfo.textContent = `${qBatch.count} LINES · #${qBatch.firstGid}–#${qBatch.lastGid}`;
      if (qBatch.lastGid) {
        S.qcFrom = qBatch.lastGid + 1;
        qcFromInp.value = S.qcFrom;
      }
      if (await copyText(qBatch.text)) {
        toast(`Copied QC Prompt + ${qBatch.count} lines`);
        qcApplyBox.hidden = false;
      }
    } catch (err) {
      toastError('QC batch export failed: ' + err.message);
      console.error(err);
    }
  });

  const polishCard = h('div', { class: 'panel-card' },
    h('div', { class: 'panel-head' },
      h('b', {}, 'AI TRANSLATION POLISH & QC BATCH'),
      qcBatchInfo
    ),
    h('div', { class: 'form-grid' },
      h('div', { class: 'field' }, h('span', {}, 'Scope'), ...scopeCtrls),
      h('div', { class: 'field' }, h('span', {}, 'Target Lines'), targetSel),
      h('div', { class: 'field' }, h('span', {}, 'From Line (#ID)'), qcFromInp),
      h('div', { class: 'field' }, h('span', {}, 'Batch Size'), qcCountInp),
      h('div', { class: 'field' }, h('span', {}, 'Prompt'), qcLangSel)
    ),
    h('div', { class: 'row', style: 'margin-bottom:0' },
      qcGenBtn,
      h('button', { class: 'sm', onclick: () => { qcApplyBox.hidden = !qcApplyBox.hidden; } }, 'Paste Polished Output'),
      h('button', { class: 'sm', onclick: () => { qcPromptBox.hidden = !qcPromptBox.hidden; } }, 'View / Edit Prompt')
    ),
    qcOutTa,
    qcPromptBox,
    qcApplyBox
  );

  const fixBtn = h('button', { class: 'sm' }, 'Auto-Fix Tags');
  fixBtn.onclick = () => withBusy(fixBtn, 'Fixing...', async () => {
    try {
      const ids = (S.fid || S.folder) ? (await P.listEntries(ctx.store, ctx.proj.id, { fid: S.fid || undefined, folder: S.folder || undefined })).map(e => e.id) : undefined;
      const n = await P.qcFixTags(ctx.store, ctx.proj.id, ids);
      markQcDirty();
      ctx.proj = await ctx.store.get('projects', ctx.proj.id);
      await refreshHeader();
      toast(`Auto-fixed tags on ${n} lines`);
      render();
    } catch (err) {
      toastError('Auto-fix tags failed: ' + err.message);
      console.error(err);
    }
  });

  const rescanBtn = h('button', { class: 'sm', onclick: () => { markQcDirty(); render(); } }, 'Rescan');
  const chipHolder = h('div', { class: 'row', style: 'margin:0' });
  const bodyBox = h('div');

  v.append(
    polishCard,
    h('div', { class: 'row', style: 'justify-content:space-between' }, chipHolder, h('div', { class: 'row', style: 'margin:0' }, fixBtn, rescanBtn)),
    bodyBox
  );

  const cacheKey = `${ctx.proj.id}|${S.scope}|${S.qcRev}`;
  if (S.qcCache && S.qcCache.key === cacheKey) {
    currentRes = S.qcCache.res;
  } else {
    bodyBox.replaceChildren(h('p', { class: 'dim' }, 'Scanning translations...'));
    const totalEntries = (ctx.proj.stats && ctx.proj.stats.total) || 0;
    if (totalEntries > 500) {
      await new Promise(r => setTimeout(r, 0));
      if (ac.signal.aborted) return;
    }
    try {
      const res = await P.qcRun(ctx.store, ctx.proj.id, {
        fid: S.fid || undefined,
        folder: S.folder || undefined,
        signal: ac.signal,
        onProgress: ({ done, total, issues }) => {
          if (total > 500 && done < total) {
            bodyBox.replaceChildren(h('div', { class: 'prog-box row', style: 'justify-content:space-between' },
              h('span', { class: 'dim' }, `Scanning ${done}/${total} lines (${issues} flagged)...`),
              h('button', { class: 'sm danger', onclick: () => ac.abort() }, 'Cancel')
            ));
          }
        }
      });
      if (ac.signal.aborted) return;
      currentRes = res;
      S.qcCache = { key: cacheKey, res };
    } catch (err) {
      bodyBox.replaceChildren(h('p', { class: 'err' }, 'QC scan failed: ' + err.message));
      toastError('QC scan failed: ' + err.message);
      console.error(err);
      return;
    }
  }

  const filterList = (mode) => {
    if (!mode || mode === 'all') return currentRes;
    if (mode === 'crit') return currentRes.filter(r => r.critical);
    if (mode === 'tag') return currentRes.filter(r => r.issues.some(i => i.type === 'tag' || i.type === 'tag_malformed' || i.type === 'br'));
    return currentRes.filter(r => r.issues.some(i => i.type === mode));
  };

  const paintResults = () => {
    const cntJp = filterList('jepang').length;
    const cntTag = filterList('tag').length;
    const cntGls = filterList('gls').length;

    const filters = [
      ['all', `All Flagged (${currentRes.length})`],
      ['jepang', `Untranslated JP (${cntJp})`],
      ['gls', `Glossary (${cntGls})`],
      ['tag', `Tags / <BR> (${cntTag})`]
    ];
    chipHolder.replaceChildren(
      ...filters.map(([k, lbl]) => h('button', {
        class: 'chip' + (S.qcFilter === k ? ' on' : ''),
        onclick: () => { S.qcFilter = k; S.qcPage = 1; paintResults(); }
      }, lbl))
    );

    const shown = filterList(S.qcFilter);
    bodyBox.replaceChildren();
    if (!shown.length) {
      bodyBox.append(h('p', { class: 'dim' }, currentRes.length ? 'No lines match this filter.' : 'No automated issues found. Use the AI Polish panel above to refine translation flow.'));
      return;
    }
    const totalPages = Math.max(1, Math.ceil(shown.length / PAGE));
    if (S.qcPage > totalPages) S.qcPage = totalPages;
    if (totalPages > 1) {
      bodyBox.append(h('div', { class: 'row' },
        h('span', { class: 'dim' }, `${shown.length} lines · Page ${S.qcPage}/${totalPages}`),
        h('button', { class: 'sm', disabled: S.qcPage <= 1, onclick: () => { S.qcPage--; paintResults(); } }, 'Prev'),
        h('button', { class: 'sm', disabled: S.qcPage >= totalPages, onclick: () => { S.qcPage++; paintResults(); } }, 'Next')
      ));
    }
    const start = (S.qcPage - 1) * PAGE;
    for (const r of shown.slice(start, start + PAGE)) {
      const c = card(r.entry);
      c.prepend(h('div', { style: 'margin-bottom:6px' }, r.issues.map(i => h('div', { class: i.type === 'gls' ? 'warn' : 'note', style: 'font-size:12px;font-weight:500' }, `${QC_TYPE_LABEL[i.type] || i.type}: ${i.desc}`))));
      bodyBox.append(c);
    }
  };
  paintResults();
}
