// ui/backlog.js – 01 BACKLOG (Translation Cards + Live VN Textbox Preview).
import * as P from '../core/project.js';
import { fixTags } from '../core/qc.js';
import { wrapText } from '../core/util.js';
import { h, lsSet, toast, toastError, copyText } from './dom.js';
import {
  ctx, S, PAGE, STAT_LABEL, isEntryDialogue,
  markQcDirty, sanitizeScope, computeScopeStats,
  refreshHeader, render, buildScopePicker
} from './state.js';
import { promptModal, openFindReplaceModal } from './modal.js';

function srcNodes(src, hideTags = false) {
  if (hideTags) {
    const cleaned = P.stripAllTagsForAi(src);
    return [cleaned || src];
  }
  const out = [];
  let last = 0;
  const re = /<T\d+>/g;
  let m;
  while ((m = re.exec(src))) {
    if (m.index > last) out.push(src.slice(last, m.index));
    out.push(h('span', { class: 'tag', 'data-tag': m[0], title: 'Click to insert into translation' }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push(src.slice(last));
  return out;
}

function formatVnPreviewText(rawTgt, rawSrc) {
  const base = (rawTgt && rawTgt.trim()) ? P.stripAllTagsForAi(rawTgt) : P.stripAllTagsForAi(rawSrc);
  const withBr = String(base || '').split('<BR>').join('\n');
  const qm = (ctx.proj && ctx.proj.settings && ctx.proj.settings.quoteMode) || 'keep';
  const quoted = P.convertJpQuotes(withBr, qm, rawSrc);
  const ww = (ctx.proj && ctx.proj.settings && ctx.proj.settings.wrapWidth) || 0;
  if (ww > 0) {
    return quoted.split('\n').map(seg => wrapText(seg, ww, '\n')).join('\n');
  }
  return quoted;
}

export function card(e) {
  let timer, cur = e;
  const hasTags = /<T\d+>/.test(e.src);
  const isChoice = e.kind === 'C' || (P.isChoiceSpeaker && P.isChoiceSpeaker(e.name));
  const isDialog = !isChoice && isEntryDialogue(e);
  const st = h('span', { class: 'st' }, STAT_LABEL[e.status] || e.status);
  const charBadge = h('span', { class: 'char-badge', title: 'Longest line character count (vs Wrap Width)' }, '');
  const updateCharBadge = (val) => {
    const clean = P.stripAllTagsForAi(val || '').split('<BR>').join('\n');
    const maxLen = clean ? clean.split('\n').reduce((m, l) => Math.max(m, l.length), 0) : 0;
    const ww = (ctx.proj && ctx.proj.settings && ctx.proj.settings.wrapWidth) || 0;
    charBadge.textContent = ww ? `${maxLen}/${ww}c` : `${maxLen}c`;
    charBadge.className = 'char-badge' + (ww && maxLen > ww ? ' over' : (ww && maxLen >= ww - 4 ? ' near' : ''));
  };
  const note = h('div', { class: 'note' }, e.note || '');
  const ta = h('textarea', {
    placeholder: isChoice ? 'Choice button translation...' : (isDialog ? 'Dialogue translation...' : 'Narration translation...'),
    rows: Math.max(2, Math.min(6, Math.ceil(e.src.length / 48)))
  });
  ta.value = S.hideTagsInEdit && hasTags ? P.stripAllTagsForAi(e.tgt) : e.tgt;
  updateCharBadge(ta.value);
  const nm = (e.name && e.name !== 'Narasi' && !isChoice) ? h('input', { class: 'nm', placeholder: 'Speaker: ' + e.name, value: e.tgtName }) : null;
  const doneBtn = h('button', { class: 'sm' }, '');
  const el = h('div', { class: 'card s-' + e.status, 'data-gid': e.gid });
  const paint = r => {
    cur = r;
    el.className = 'card s-' + r.status;
    st.textContent = STAT_LABEL[r.status] || r.status;
    note.textContent = r.note || '';
    doneBtn.textContent = r.status === 'done' ? 'Reopen' : 'Done';
  };
  const save = async (extra = {}) => {
    clearTimeout(timer);
    try {
      const updated = await P.setTranslation(ctx.store, e.id, {
        tgt: ta.value,
        tgtName: nm ? nm.value.trim() : undefined,
        autoFix: S.hideTagsInEdit || !!extra.autoFix,
        ...extra
      });
      markQcDirty();
      paint(updated);
      await refreshHeader();
      if (ctx.onEntryMutatedFn) await ctx.onEntryMutatedFn();
    } catch (err) {
      toastError('Save failed: ' + err.message);
      console.error(err);
    }
  };
  ta.addEventListener('focus', () => { if (ctx.updatePreviewFn) ctx.updatePreviewFn(cur, ta.value, nm ? nm.value : ''); });
  ta.addEventListener('input', () => {
    updateCharBadge(ta.value);
    if (ctx.updatePreviewFn) ctx.updatePreviewFn(cur, ta.value, nm ? nm.value : '');
    clearTimeout(timer);
    timer = setTimeout(save, 600);
  });
  ta.addEventListener('blur', () => {
    const cmp = S.hideTagsInEdit && hasTags ? P.stripAllTagsForAi(cur.tgt) : cur.tgt;
    if (ta.value !== cmp) save();
  });
  if (nm) {
    nm.addEventListener('input', () => { if (ctx.updatePreviewFn) ctx.updatePreviewFn(cur, ta.value, nm.value); });
    nm.addEventListener('change', () => save());
  }
  doneBtn.onclick = () => save({ status: cur.status === 'done' ? 'draft' : 'done', autoFix: true });
  ta.addEventListener('keydown', async ev => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      await save({ status: ta.value.trim() ? 'done' : undefined, autoFix: true });
      const nx = el.nextElementSibling;
      if (nx && nx.querySelector('textarea')) { nx.querySelector('textarea').focus(); nx.scrollIntoView({ block: 'center' }); }
    } else if (ev.altKey && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
      ev.preventDefault();
      const sib = ev.key === 'ArrowDown' ? el.nextElementSibling : el.previousElementSibling;
      if (sib && sib.classList && sib.classList.contains('card') && sib.querySelector('textarea')) {
        sib.querySelector('textarea').focus();
        sib.scrollIntoView({ block: 'center' });
      }
    }
  });
  const src = h('div', { class: 'src' }, srcNodes(e.src, S.hideTagsInEdit));
  src.addEventListener('click', ev => {
    const t = ev.target.dataset && ev.target.dataset.tag;
    if (t) {
      const p = ta.selectionStart ?? ta.value.length;
      ta.setRangeText(t, p, ta.selectionEnd ?? p, 'end');
      ta.focus();
      ta.dispatchEvent(new Event('input'));
    }
  });
  const kClass = isChoice ? 'k-choice' : (isDialog ? 'k-dialog' : 'k-narasi');
  const kLabel = isChoice ? 'Choice' : (isDialog ? 'Dialog' : 'Narration');
  const fixTagBtn = (!S.hideTagsInEdit && hasTags) ? h('button', {
    class: 'sm',
    title: 'Automatically reattach <T#> tags from source',
    onclick: async () => {
      ta.value = fixTags(e.src, ta.value || '');
      await save({ autoFix: true });
      toast('Tags reattached');
    }
  }, 'Fix Tags') : null;
  if (nm) nm.hidden = true;
  const spkEl = (e.name && e.name !== 'Narasi' && !isChoice) ? h('span', {
    class: 'spk-badge',
    style: 'cursor:pointer',
    title: 'Click to set translated speaker name across project (Glossary)',
    onclick: async () => {
      const curName = cur.tgtName || (ctx.proj.glossary && ctx.proj.glossary[e.name]) || e.name;
      const nextName = await promptModal({
        title: 'RENAME SPEAKER GLOBALLY',
        message: `Set translated name for speaker "${e.name}" across the entire project (leave empty to reset):`,
        defaultValue: curName,
        placeholder: e.name,
        confirmLabel: 'Apply Globally'
      });
      if (nextName === null) return;
      try {
        const n = await P.renameSpeakerGlobally(ctx.store, ctx.proj.id, e.name, nextName);
        markQcDirty();
        ctx.proj = await ctx.store.get('projects', ctx.proj.id);
        cur.tgtName = nextName.trim();
        spkEl.textContent = cur.tgtName && cur.tgtName !== e.name ? `${e.name} → ${cur.tgtName}` : e.name;
        if (ctx.updatePreviewFn) ctx.updatePreviewFn(cur, ta.value, cur.tgtName);
        toast(`Speaker "${e.name}" → "${cur.tgtName || e.name}" (${n} lines updated)`);
        if (ctx.onEntryMutatedFn) await ctx.onEntryMutatedFn({ refreshList: true });
      } catch (err) {
        toastError('Rename speaker failed: ' + err.message);
        console.error(err);
      }
    }
  }, (e.tgtName && e.tgtName !== e.name) ? `${e.name} → ${e.tgtName}` : e.name) : null;

  el.append(...[
    h('div', { class: 'h' },
      spkEl,
      h('span', { style: 'color:var(--ink)' }, `#${String(e.gid).padStart(6, '0')}`),
      h('span', { class: 'badge ' + kClass }, kLabel),
      charBadge,
      st,
      fixTagBtn,
      h('button', { class: 'sm', onclick: async () => { toast((await copyText(P.stripAllTagsForAi(e.src))) ? 'Copied JP text' : 'Copy failed'); } }, 'Copy JP'),
      doneBtn
    ),
    h('div', { class: 'card-grid' }, src, ta),
    note
  ].filter(Boolean));
  paint(e);
  return el;
}

export async function renderEdit(v) {
  let files = await P.listFiles(ctx.store, ctx.proj.id);
  if (!files.length) {
    v.append(h('p', { class: 'dim' }, 'No files in archive. Open 05 ARCHIVE to import script files or a folder.'));
    return;
  }
  sanitizeScope(files);
  const rfids = P.resolveScopeFids(files, { fid: S.fid, folder: S.folder });
  const scopeCtrls = buildScopePicker(files, () => { S.page = 1; render(); });
  let listSeq = 0;

  const q = h('input', { class: 'grow', placeholder: 'Search backlog text, speaker, or #ID...', value: S.q });
  const clearQBtn = h('button', {
    class: 'sm',
    hidden: !S.q,
    title: 'Clear search query',
    onclick: () => { q.value = ''; S.q = ''; clearQBtn.hidden = true; S.page = 1; list(); }
  }, 'Clear ×');
  let qt;
  q.addEventListener('input', () => {
    clearQBtn.hidden = !q.value;
    clearTimeout(qt);
    qt = setTimeout(() => { S.q = q.value; S.page = 1; list(); }, 140);
  });
  q.addEventListener('keydown', e => {
    if (e.key === 'Enter') { clearTimeout(qt); S.q = q.value; S.page = 1; list(); }
  });

  const statusDefs = [
    ['', 'All', 'total'],
    ['todo', 'Untranslated', 'todo'],
    ['draft', 'Draft', 'draft'],
    ['done', 'Done', 'done'],
    ['flag', 'Flagged', 'flag']
  ];
  const statusBtns = statusDefs.map(([k]) => h('button', {
    class: 'chip' + (S.status === k ? ' on' : ''),
    onclick: () => { S.status = k; S.page = 1; render(); }
  }, ''));
  const paintStatusChips = (stObj) => {
    const stStats = stObj || { total: 0, todo: 0, draft: 0, done: 0, flag: 0 };
    statusDefs.forEach(([, label, field], idx) => {
      statusBtns[idx].textContent = `${label} (${stStats[field] || 0})`;
    });
  };
  paintStatusChips(computeScopeStats(files, rfids));
  const refreshStatusChips = async () => {
    if (!ctx.proj) return;
    files = await P.listFiles(ctx.store, ctx.proj.id);
    const curRfids = P.resolveScopeFids(files, { fid: S.fid, folder: S.folder });
    paintStatusChips(computeScopeStats(files, curRfids));
  };

  const hideTagsChk = h('input', { type: 'checkbox', checked: S.hideTagsInEdit, onchange: () => { S.hideTagsInEdit = hideTagsChk.checked; list(); } });
  const prevChk = h('input', {
    type: 'checkbox',
    checked: S.showVnPreview,
    onchange: () => {
      S.showVnPreview = prevChk.checked;
      lsSet('vien.preview', S.showVnPreview ? '1' : '0');
      previewWrap.hidden = !S.showVnPreview;
    }
  });

  const chips = h('div', { class: 'row backlog-chips' },
    statusBtns,
    h('button', { class: 'chip' + (S.onlyChoices ? ' on' : ''), title: 'Filter only branching choice options (Choice / Pilihan)', onclick: () => { S.onlyChoices = !S.onlyChoices; S.page = 1; render(); } }, 'Choices'),
    h('button', { class: 'chip chip-right', onclick: () => openFindReplaceModal({ files, jumpToGid, refreshStatusChips, refreshList: () => list() }) }, 'Find & Replace'),
    h('label', { class: 'pill-chk', title: 'Show live Visual Novel message box preview while editing' }, prevChk, 'VN Box Preview'),
    h('label', { class: 'pill-chk', title: 'Hide <T#> tags and reattach them automatically on save' }, hideTagsChk, 'Auto-tag')
  );

  // Live VN Textbox Preview element
  const vnPlate = h('span', { class: 'vn-nameplate' }, 'Speaker');
  const vnMeta = h('span', { class: 'vn-meta' }, 'LIVE MESSAGE WINDOW PREVIEW');
  const vnText = h('div', { class: 'vn-text' }, 'Select or type in any backlog line below to preview it inside the Visual Novel message box.');
  const vnSrcSub = h('div', { class: 'vn-src-sub' }, '');
  const previewWrap = h('div', { class: 'vn-preview-wrap', hidden: !S.showVnPreview },
    h('div', { class: 'vn-stage' },
      h('div', { class: 'vn-box' },
        h('div', { class: 'vn-top' }, vnPlate, vnMeta),
        vnText,
        vnSrcSub
      )
    )
  );

  ctx.updatePreviewFn = (entry, liveTgt, liveSpeaker) => {
    if (!entry) return;
    const isChoice = entry.kind === 'C' || (P.isChoiceSpeaker && P.isChoiceSpeaker(entry.name));
    const isDialog = !isChoice && isEntryDialogue(entry);
    const spk = isChoice ? 'CHOICE' : ((liveSpeaker && liveSpeaker.trim()) || entry.tgtName || (isDialog ? (entry.name && !P.isNarrationSpeaker(entry.name) ? entry.name : 'DIALOGUE') : 'NARRATION'));
    vnPlate.textContent = spk;
    vnPlate.className = 'vn-nameplate' + (isDialog ? '' : ' narasi');
    const formatted = formatVnPreviewText(liveTgt !== undefined ? liveTgt : entry.tgt, entry.src);
    vnText.textContent = (formatted || '') + ' ▾';
    const lines = (formatted || '').split('\n');
    const maxLine = lines.reduce((m, l) => Math.max(m, l.length), 0);
    const ww = ctx.proj.settings.wrapWidth || 0;
    vnMeta.textContent = `#${String(entry.gid).padStart(6, '0')} · ${lines.length} line${lines.length > 1 ? 's' : ''} · max ${maxLine} chars` + (ww ? ` (wrap: ${ww})` : '');
    vnSrcSub.textContent = `JP: ${P.stripAllTagsForAi(entry.src)}`;
  };

  const box = h('div');
  v.append(h('div', { class: 'row backlog-search' }, ...scopeCtrls, q, clearQBtn), chips, previewWrap, box);

  async function jumpToGid(targetGid) {
    if (!targetGid || targetGid < 1) return;
    const before = await P.listEntriesPage(ctx.store, ctx.proj.id, {
      fid: rfids && rfids.length === 1 ? rfids[0] : undefined,
      fids: rfids && rfids.length > 1 ? rfids : undefined,
      status: S.status || undefined,
      q: S.q || undefined,
      onlyChoices: S.onlyChoices,
      offset: 0,
      limit: 1,
      gidFrom: targetGid
    });
    if (!before.items.length) { toast(`Line #${targetGid} not found in current filter`); return; }
    if (!S.fid && !S.folder && !S.status && !S.q && !S.onlyChoices) {
      S.page = Math.max(1, Math.ceil(targetGid / PAGE));
    } else {
      const allMatching = await P.listEntries(ctx.store, ctx.proj.id, {
        fid: S.fid || undefined,
        folder: S.folder || undefined,
        status: S.status || undefined,
        q: S.q || undefined,
        onlyChoices: S.onlyChoices
      });
      const idx = allMatching.findIndex(e => e.gid >= targetGid);
      if (idx >= 0) S.page = Math.floor(idx / PAGE) + 1;
    }
    await list(before.items[0].gid);
  }

  async function list(focusGid = null) {
    const mySeq = ++listSeq;
    let pgRes = await P.listEntriesPage(ctx.store, ctx.proj.id, {
      fid: rfids && rfids.length === 1 ? rfids[0] : undefined,
      fids: rfids && rfids.length > 1 ? rfids : undefined,
      status: S.status || undefined,
      q: S.q || undefined,
      onlyChoices: S.onlyChoices,
      offset: (S.page - 1) * PAGE,
      limit: PAGE
    });
    if (mySeq !== listSeq) return;
    const total = pgRes.total;
    const totalPages = Math.max(1, Math.ceil(total / PAGE));
    if (S.page > totalPages) {
      S.page = totalPages;
      pgRes = await P.listEntriesPage(ctx.store, ctx.proj.id, {
        fid: rfids && rfids.length === 1 ? rfids[0] : undefined,
        fids: rfids && rfids.length > 1 ? rfids : undefined,
        status: S.status || undefined,
        q: S.q || undefined,
        onlyChoices: S.onlyChoices,
        offset: (S.page - 1) * PAGE,
        limit: PAGE
      });
      if (mySeq !== listSeq) return;
    }

    const jumpInp = h('input', { type: 'number', min: 1, placeholder: '#ID', style: 'width:76px;padding:4px 8px;font-size:12px' });
    jumpInp.addEventListener('keydown', e => { if (e.key === 'Enter') jumpToGid(+jumpInp.value); });

    // Single header element as child #1 of `box` so `.card:nth-child(2)` is always the first card
    const topBar = h('div', { class: 'row', style: 'margin:4px 0 8px' },
      h('span', { class: 'dim', style: 'font-family:var(--mono)' }, `BACKLOG: ${total} LINES` + (totalPages > 1 ? ` · PAGE ${S.page}/${totalPages}` : '')),
      totalPages > 1 ? h('button', { class: 'sm', disabled: S.page <= 1, onclick: () => { if (S.page > 1) { S.page--; list(); } } }, 'Prev') : null,
      totalPages > 1 ? h('button', { class: 'sm', disabled: S.page >= totalPages, onclick: () => { if (S.page < totalPages) { S.page++; list(); } } }, 'Next') : null,
      total > PAGE ? jumpInp : null,
      total > PAGE ? h('button', { class: 'sm', onclick: () => jumpToGid(+jumpInp.value) }, 'Jump') : null
    );

    box.replaceChildren(topBar);
    if (pgRes.items.length && ctx.updatePreviewFn) ctx.updatePreviewFn(pgRes.items[0]);
    for (const e of pgRes.items) box.append(card(e));

    if (totalPages > 1) {
      box.append(h('div', { class: 'row', style: 'justify-content:space-between;margin-top:10px' },
        h('button', { class: 'sm', disabled: S.page <= 1, onclick: () => { S.page--; list(); window.scrollTo(0, 0); } }, 'Prev Page'),
        h('span', { class: 'dim', style: 'font-family:var(--mono)' }, `PAGE ${S.page} / ${totalPages}`),
        h('button', { class: 'sm', disabled: S.page >= totalPages, onclick: () => { S.page++; list(); window.scrollTo(0, 0); } }, 'Next Page')
      ));
    }
    if (focusGid) {
      const targetEl = box.querySelector(`.card[data-gid="${focusGid}"] textarea`);
      if (targetEl) { targetEl.focus(); targetEl.scrollIntoView({ block: 'center' }); }
    }
  }

  ctx.onEntryMutatedFn = async (opts = {}) => {
    await refreshStatusChips();
    if (opts.refreshList) await list();
  };
  await list();
}
