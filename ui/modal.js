// ui/modal.js – In-app custom dialogs (confirmModal, promptModal), Log Viewer Modal, and Find & Replace Modal.
import * as P from '../core/project.js';
import { formatLog, summarizeLog } from '../core/log.js';
import { $, h, toast, toastError, download, copyText, withBusy } from './dom.js';
import { ctx, S, markQcDirty, refreshHeader } from './state.js';

export function confirmModal({ title = 'Confirm Action', message = '', confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false } = {}) {
  return new Promise(resolve => {
    const prevFocus = document.activeElement;
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey);
      bg.remove();
      if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
        try { prevFocus.focus(); } catch (e) { /* ignore */ }
      }
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    };
    const cancelBtn = h('button', { onclick: () => finish(false) }, cancelLabel);
    const okBtn = h('button', { class: danger ? 'danger-pri' : 'pri', onclick: () => finish(true) }, confirmLabel);
    const bg = h('div', {
      class: 'modal-bg dialog-layer',
      role: 'dialog',
      'aria-modal': 'true',
      onclick: e => { if (e.target === bg) finish(false); }
    },
      h('div', { class: 'modal dialog-modal' + (danger ? ' dialog-danger' : '') },
        h('div', { class: 'modal-h', style: 'justify-content:space-between' },
          h('b', { style: `font:700 13px var(--mono);letter-spacing:1px;color:${danger ? 'var(--red)' : 'var(--amber)'}` }, title),
          h('button', { class: 'sm', 'aria-label': 'Close', onclick: () => finish(false) }, '×')
        ),
        h('div', { class: 'dialog-b' }, h('p', { class: 'dialog-msg' }, message)),
        h('div', { class: 'dialog-actions' }, cancelBtn, okBtn)
      )
    );
    document.addEventListener('keydown', onKey);
    document.body.append(bg);
    (danger ? cancelBtn : okBtn).focus();
  });
}

export function promptModal({ title = 'Input', message = '', defaultValue = '', placeholder = '', confirmLabel = 'Save', cancelLabel = 'Cancel' } = {}) {
  return new Promise(resolve => {
    const prevFocus = document.activeElement;
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey);
      bg.remove();
      if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
        try { prevFocus.focus(); } catch (e) { /* ignore */ }
      }
      resolve(val);
    };
    const inp = h('input', { class: 'dialog-input', value: defaultValue, placeholder });
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); finish(null); }
    };
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(inp.value); }
    });
    const cancelBtn = h('button', { onclick: () => finish(null) }, cancelLabel);
    const okBtn = h('button', { class: 'pri', onclick: () => finish(inp.value) }, confirmLabel);
    const bg = h('div', {
      class: 'modal-bg dialog-layer',
      role: 'dialog',
      'aria-modal': 'true',
      onclick: e => { if (e.target === bg) finish(null); }
    },
      h('div', { class: 'modal dialog-modal' },
        h('div', { class: 'modal-h', style: 'justify-content:space-between' },
          h('b', { style: 'font:700 13px var(--mono);letter-spacing:1px;color:var(--amber)' }, title),
          h('button', { class: 'sm', 'aria-label': 'Close', onclick: () => finish(null) }, '×')
        ),
        h('div', { class: 'dialog-b' },
          message ? h('p', { class: 'dialog-msg' }, message) : null,
          inp
        ),
        h('div', { class: 'dialog-actions' }, cancelBtn, okBtn)
      )
    );
    document.addEventListener('keydown', onKey);
    document.body.append(bg);
    inp.focus();
    inp.select();
  });
}

export function openLogModal(fileObj, preferExport = false) {
  const existing = $('#log-modal'); if (existing) existing.remove();
  let mode = (preferExport && fileObj.lastExportLog) ? 'export' : 'import';
  let levelFilter = '';

  const closeLog = () => {
    document.removeEventListener('keydown', onLogKey);
    bg.remove();
  };
  const onLogKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeLog(); }
  };

  const bg = h('div', { id: 'log-modal', class: 'modal-bg', onclick: e => { if (e.target === bg) closeLog(); } });
  const modal = h('div', { class: 'modal' });
  const head = h('div', { class: 'modal-h' });
  const body = h('div', { class: 'modal-b' });

  const renderModal = () => {
    const activeLog = (mode === 'export' && fileObj.lastExportLog) ? fileObj.lastExportLog : (fileObj.importLog || { entries: [] });
    const entries = activeLog.entries || [];
    const status = summarizeLog(entries);
    const meta = { path: fileObj.path || fileObj.name, name: fileObj.name, kind: fileObj.kind, size: fileObj.size, entryCount: fileObj.entryCount, ...(activeLog.meta || {}) };

    head.replaceChildren(
      h('span', { class: 'dot ' + status }),
      h('b', {}, fileObj.path || fileObj.name),
      h('span', { class: 'badge' }, status.toUpperCase()),
      fileObj.lastExportLog ? h('button', { class: 'chip' + (mode === 'import' ? ' on' : ''), onclick: () => { mode = 'import'; renderModal(); } }, 'Import Log') : null,
      fileObj.lastExportLog ? h('button', { class: 'chip' + (mode === 'export' ? ' on' : ''), onclick: () => { mode = 'export'; renderModal(); } }, 'Repack Log') : null,
      h('span', { style: 'margin-left:auto' }),
      [['', 'All'], ['info', 'Info'], ['warn', 'Warn'], ['error', 'Error']].map(([lv, lb]) =>
        h('button', { class: 'chip' + (levelFilter === lv ? ' on' : ''), onclick: () => { levelFilter = lv; renderModal(); } }, lb)
      ),
      h('button', { class: 'sm', onclick: async () => {
        const txt = formatLog(activeLog, meta);
        toast((await copyText(txt)) ? 'Log copied' : 'Copy failed');
      } }, 'Copy Log'),
      h('button', { class: 'sm pri', onclick: () => {
        const txt = formatLog(activeLog, meta);
        download((fileObj.name || 'scn') + '.log.txt', new TextEncoder().encode(txt), 'text/plain;charset=utf-8');
      } }, 'Download (.txt)'),
      h('button', { class: 'sm danger', onclick: closeLog }, 'Close')
    );

    body.replaceChildren();
    const filtered = levelFilter ? entries.filter(e => e.level === levelFilter) : entries;
    if (!filtered.length) {
      body.append(h('p', { class: 'dim' }, 'No log entries for this filter.'));
      return;
    }
    const groups = [];
    const byStep = new Map();
    for (const e of filtered) {
      const st = e.step || 'scn';
      if (!byStep.has(st)) {
        const g = { step: st, items: [] };
        byStep.set(st, g);
        groups.push(g);
      }
      byStep.get(st).items.push(e);
    }
    for (const g of groups) {
      const stepStatus = summarizeLog(g.items);
      const det = h('details', { class: 'log-step', open: true },
        h('summary', {}, h('span', { class: 'dot ' + stepStatus }), `[${g.step}] (${g.items.length})`)
      );
      for (const item of g.items) {
        const cls = item.level === 'error' ? 'err' : item.level === 'warn' ? 'warn' : '';
        const dataText = item.data ? '\n  ' + Object.entries(item.data).map(([k, val]) => `${k}=${typeof val === 'string' ? val : JSON.stringify(val)}`).join(' · ') : '';
        det.append(h('div', { class: 'log-line ' + cls }, `[+${Number(item.t || 0).toFixed(2)}ms] [${String(item.level).toUpperCase()}] ${item.msg}${dataText}`));
      }
      body.append(det);
    }
  };

  renderModal();
  modal.append(head, body);
  bg.append(modal);
  document.addEventListener('keydown', onLogKey);
  document.body.append(bg);
}

export async function openFindReplaceModal({ files, jumpToGid, refreshStatusChips, refreshList }) {
  const existing = $('#fr-modal'); if (existing) existing.remove();
  const fileMap = new Map(files.map(f => [f.id, f.path || f.name]));
  const allScopeEntries = await P.listEntries(ctx.store, ctx.proj.id, { fid: S.fid || undefined, folder: S.folder || undefined });
  const excludedIds = new Set();

  const findInp = h('input', { class: 'grow', placeholder: 'Find text or pattern...', value: S.frFind || '' });
  const repInp = h('input', { class: 'grow', placeholder: 'Replace with...', value: S.frReplace || '' });
  const scopeSel = h('select', { onchange: () => { S.frTarget = scopeSel.value; refreshMatches(); } }, [
    ['all', 'All Text'],
    ['tgt', 'Translation Only'],
    ['src', 'Source (JP) Only'],
    ['speaker', 'Speaker Name']
  ].map(([k, l]) => h('option', { value: k, selected: (S.frTarget || 'all') === k }, l)));

  const chkPreserve = h('input', { type: 'checkbox', checked: S.frPreserve !== false, onchange: () => { S.frPreserve = chkPreserve.checked; refreshMatches(); } });
  const chkCase = h('input', { type: 'checkbox', checked: !!S.frCase, onchange: () => { S.frCase = chkCase.checked; refreshMatches(); } });
  const chkExact = h('input', { type: 'checkbox', checked: !!S.frExact, onchange: () => { S.frExact = chkExact.checked; refreshMatches(); } });
  const chkRegex = h('input', { type: 'checkbox', checked: !!S.frRegex, onchange: () => { S.frRegex = chkRegex.checked; refreshMatches(); } });
  const chkTransOnly = h('input', { type: 'checkbox', checked: !!S.frTransOnly, onchange: () => { S.frTransOnly = chkTransOnly.checked; refreshMatches(); } });

  const countLbl = h('span', { class: 'dim', style: 'font-family:var(--mono)' }, 'MATCHES: 0 LINES');
  const listBox = h('div', { style: 'max-height:48vh;overflow-y:auto;padding-right:2px' });
  let matchedEntries = [];

  const renderHighlighted = (text, re) => {
    const clean = P.stripAllTagsForAi(text || '');
    if (!re || !clean) return [clean];
    const nodes = [];
    let last = 0;
    const cloneRe = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    let m;
    while ((m = cloneRe.exec(clean)) !== null) {
      if (!m[0]) { cloneRe.lastIndex++; continue; }
      if (m.index > last) nodes.push(clean.slice(last, m.index));
      nodes.push(h('mark', { class: 'fr-hl' }, m[0]));
      last = m.index + m[0].length;
    }
    if (last < clean.length) nodes.push(clean.slice(last));
    return nodes.length ? nodes : [clean];
  };

  const closeFr = () => {
    document.removeEventListener('keydown', onFrKey);
    bg.remove();
  };
  const onFrKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeFr(); }
  };

  const refreshMatches = () => {
    S.frFind = findInp.value;
    S.frReplace = repInp.value;
    const qStr = findInp.value;
    if (!qStr) {
      matchedEntries = [];
      countLbl.textContent = 'MATCHES: 0 LINES — Enter a search term above';
      listBox.replaceChildren();
      return;
    }
    const re = P.buildFindRegex(qStr, { regex: chkRegex.checked, matchCase: chkCase.checked, exactMatch: chkExact.checked });
    if (!re) {
      matchedEntries = [];
      countLbl.textContent = 'INVALID REGEX PATTERN';
      listBox.replaceChildren();
      return;
    }
    const tgtField = scopeSel.value;
    matchedEntries = [];
    for (const e of allScopeEntries) {
      if (chkTransOnly.checked && (!e.tgt || !e.tgt.trim())) continue;
      if (tgtField === 'speaker') {
        const spk = e.tgtName || e.name || '';
        if (P.countSafeMatches(spk, re) > 0) matchedEntries.push(e);
      } else if (tgtField === 'tgt') {
        if (e.tgt && P.countSafeMatches(e.tgt, re) > 0) matchedEntries.push(e);
      } else if (tgtField === 'src') {
        if (e.src && P.countSafeMatches(e.src, re) > 0) matchedEntries.push(e);
      } else {
        if ((e.tgt && P.countSafeMatches(e.tgt, re) > 0) || (e.src && P.countSafeMatches(e.src, re) > 0)) {
          matchedEntries.push(e);
        }
      }
    }

    const activeCount = matchedEntries.filter(e => !excludedIds.has(e.id)).length;
    countLbl.textContent = excludedIds.size
      ? `MATCHES: ${matchedEntries.length} LINES (${activeCount} ACTIVE)`
      : `MATCHES: ${matchedEntries.length} LINES`;

    const shown = matchedEntries.slice(0, 150);
    const cards = shown.map(e => {
      const isEx = excludedIds.has(e.id);
      const fname = fileMap.get(e.fid) || 'script';
      const spkLabel = e.tgtName || (e.name && e.name !== 'Narasi' ? e.name : 'Narration');
      const primaryText = tgtField === 'speaker'
        ? (e.tgtName || e.name || '')
        : (tgtField === 'src' ? e.src : (e.tgt && P.countSafeMatches(e.tgt, re) > 0 ? e.tgt : e.src));
      const baseForReplace = tgtField === 'speaker' ? (e.tgtName || e.name || '') : (e.tgt || '');
      const previewOut = baseForReplace
        ? P.stripAllTagsForAi(P.replaceSafeSegments(baseForReplace, re, repInp.value, { preserveCase: chkPreserve.checked }).out)
        : '(untranslated)';

      return h('div', { class: 'fr-card' + (isEx ? ' excluded' : '') },
        h('div', { class: 'fr-card-hdr' },
          h('span', {
            style: 'cursor:pointer',
            title: 'Click to jump to this line in 01 BACKLOG',
            onclick: () => { closeFr(); jumpToGid(e.gid); }
          }, `#${String(e.gid).padStart(6, '0')} · ${fname} · [${spkLabel}]`),
          h('button', {
            class: 'sm',
            title: isEx ? 'Include this line in Replace All' : 'Exclude this line from Replace All',
            onclick: ev => {
              ev.stopPropagation();
              if (excludedIds.has(e.id)) excludedIds.delete(e.id);
              else excludedIds.add(e.id);
              refreshMatches();
            }
          }, isEx ? 'Include' : 'Exclude ×')
        ),
        h('div', { class: 'fr-line' }, h('span', { class: 'dim', style: 'font:600 11px var(--mono);margin-right:6px' }, 'BEFORE:'), ...renderHighlighted(primaryText, re)),
        h('div', { class: 'fr-divider' }),
        h('div', { class: 'fr-line dim' }, h('span', { style: 'font:600 11px var(--mono);margin-right:12px;color:var(--mint)' }, 'AFTER:'), previewOut)
      );
    });
    if (matchedEntries.length > 150) {
      cards.push(h('div', { class: 'dim', style: 'text-align:center;padding:6px' }, `... and ${matchedEntries.length - 150} more matching lines (included in Replace All).`));
    }
    listBox.replaceChildren(...cards);
  };

  let ft;
  findInp.addEventListener('input', () => { clearTimeout(ft); ft = setTimeout(refreshMatches, 100); });
  repInp.addEventListener('input', () => { clearTimeout(ft); ft = setTimeout(refreshMatches, 100); });

  const replaceAllBtn = h('button', {
    class: 'pri',
    onclick: () => withBusy(replaceAllBtn, 'Replacing...', async () => {
      if (!findInp.value) return toast('Enter text to find');
      try {
        const r = await P.replaceInTranslations(ctx.store, ctx.proj.id, {
          findText: findInp.value,
          replaceText: repInp.value,
          fid: S.fid || undefined,
          folder: S.folder || undefined,
          targetField: scopeSel.value,
          regex: chkRegex.checked,
          matchCase: chkCase.checked,
          preserveCase: chkPreserve.checked,
          exactMatch: chkExact.checked,
          translatedOnly: chkTransOnly.checked,
          excludeIds: excludedIds
        });
        if (!r.replacedEntries) return toast('No matching translations to replace');
        markQcDirty();
        ctx.proj = await ctx.store.get('projects', ctx.proj.id);
        const fresh = await P.listEntries(ctx.store, ctx.proj.id, { fid: S.fid || undefined, folder: S.folder || undefined });
        allScopeEntries.length = 0;
        allScopeEntries.push(...fresh);
        toast(`Replaced ${r.occurrences} occurrences across ${r.replacedEntries} lines`);
        refreshMatches();
        await refreshHeader();
        if (refreshStatusChips) await refreshStatusChips();
        if (refreshList) await refreshList();
      } catch (err) {
        toastError('Replace failed: ' + err.message);
        console.error(err);
      }
    })
  }, 'Replace All');

  const undoFrBtn = h('button', {
    class: 'danger sm',
    onclick: () => withBusy(undoFrBtn, 'Reverting...', async () => {
      try {
        const n = await P.undoApply(ctx.store, ctx.proj.id);
        if (!n) return toast('Nothing to undo');
        markQcDirty();
        ctx.proj = await ctx.store.get('projects', ctx.proj.id);
        const fresh = await P.listEntries(ctx.store, ctx.proj.id, { fid: S.fid || undefined, folder: S.folder || undefined });
        allScopeEntries.length = 0;
        allScopeEntries.push(...fresh);
        toast(`Reverted ${n} lines`);
        refreshMatches();
        await refreshHeader();
        if (refreshStatusChips) await refreshStatusChips();
        if (refreshList) await refreshList();
      } catch (err) {
        toastError('Undo failed: ' + err.message);
        console.error(err);
      }
    })
  }, 'Undo');

  const bg = h('div', { id: 'fr-modal', class: 'modal-bg', onclick: e => { if (e.target === bg) closeFr(); } },
    h('div', { class: 'modal', style: 'max-width:860px' },
      h('div', { class: 'modal-h', style: 'justify-content:space-between' },
        h('b', { style: 'font:700 13px var(--mono);letter-spacing:1px;color:var(--amber)' }, 'SYSTEM // FIND & REPLACE'),
        h('button', { class: 'sm', onclick: closeFr }, 'Close ×')
      ),
      h('div', { class: 'modal-b', style: 'font-family:var(--sans)' },
        h('div', { class: 'fr-sec' },
          h('div', { class: 'row', style: 'margin-bottom:8px' },
            findInp,
            repInp,
            scopeSel,
            replaceAllBtn,
            undoFrBtn,
            h('button', {
              class: 'sm',
              onclick: () => {
                findInp.value = ''; repInp.value = '';
                chkRegex.checked = false; chkCase.checked = false; chkPreserve.checked = true;
                chkExact.checked = false; chkTransOnly.checked = false;
                scopeSel.value = 'all';
                excludedIds.clear();
                refreshMatches();
              }
            }, 'Reset')
          ),
          h('div', { class: 'row', style: 'margin-bottom:0' },
            h('label', { class: 'pill-chk' }, chkPreserve, 'Preserve Case'),
            h('label', { class: 'pill-chk' }, chkCase, 'Match Case'),
            h('label', { class: 'pill-chk' }, chkExact, 'Whole Word'),
            h('label', { class: 'pill-chk' }, chkRegex, 'Regex'),
            h('label', { class: 'pill-chk' }, chkTransOnly, 'Translated Only')
          )
        ),
        h('div', { class: 'row', style: 'justify-content:space-between;margin:8px 0' },
          countLbl,
          h('div', { class: 'row', style: 'margin:0' },
            h('button', { class: 'sm', onclick: () => { excludedIds.clear(); refreshMatches(); } }, 'Include All'),
            h('button', { class: 'sm', onclick: () => { matchedEntries.forEach(e => excludedIds.add(e.id)); refreshMatches(); } }, 'Exclude All')
          )
        ),
        listBox
      )
    )
  );
  document.addEventListener('keydown', onFrKey);
  document.body.append(bg);
  findInp.focus();
  if (findInp.value) refreshMatches();
}
