// ui/archive.js – 05 ARCHIVE (Files & Folder Import, Repack, Export, Re-parse & Delete).
import * as P from '../core/project.js';
import { KIND_LABEL } from '../core/engines/index.js';
import { createZipWriter } from '../core/zip.js';
import { h, toast, toastError, download, withBusy, createProgressBox } from './dom.js';
import { ctx, S, markQcDirty, applyScope, sanitizeScope, render } from './state.js';
import { confirmModal, openLogModal } from './modal.js';

const repackOpts = () => ({
  textOut: 'keep',
  wrapSep: ctx.proj.settings.wrapSep || 'auto',
  wrapSepCustom: ctx.proj.settings.wrapSepCustom || '',
  rt2AsSpace: (ctx.proj.settings.wrapSep === 'rt2') || !!ctx.proj.settings.rt2AsSpace
});

function stripTopFolder(relPath) {
  const norm = P.normPath(relPath);
  const slash = norm.indexOf('/');
  return slash >= 0 ? norm.slice(slash + 1) : norm;
}

async function collectDroppedItems(dataTransfer) {
  if (dataTransfer.items && dataTransfer.items.length) {
    const entries = [];
    for (let i = 0; i < dataTransfer.items.length; i++) {
      const it = dataTransfer.items[i];
      if (it.webkitGetAsEntry) {
        const en = it.webkitGetAsEntry();
        if (en) entries.push(en);
      }
    }
    if (entries.some(e => e.isDirectory)) {
      const out = [];
      async function walkEntry(ent, prefix) {
        if (ent.isFile) {
          const file = await new Promise((res, rej) => ent.file(res, rej));
          const relPath = prefix ? `${prefix}/${file.name}` : file.name;
          out.push({ name: file.name, path: relPath, file });
        } else if (ent.isDirectory) {
          const reader = ent.createReader();
          const subPrefix = prefix ? `${prefix}/${ent.name}` : ent.name;
          while (true) {
            const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
            if (!batch || !batch.length) break;
            for (const child of batch) await walkEntry(child, subPrefix);
          }
        }
      }
      const singleRootDir = entries.length === 1 && entries[0].isDirectory;
      for (const ent of entries) {
        await walkEntry(ent, singleRootDir ? '' : '');
      }
      return { items: out, isFolder: true };
    }
  }
  const files = [...(dataTransfer.files || [])];
  const hasRel = files.some(f => f.webkitRelativePath && f.webkitRelativePath.includes('/'));
  return {
    items: files.map(f => ({
      name: f.name,
      path: f.webkitRelativePath ? stripTopFolder(f.webkitRelativePath) : f.name,
      file: f
    })),
    isFolder: hasRel
  };
}

async function addSingleOrMultiFiles(fileList, opts) {
  const existingFiles = await P.listFiles(ctx.store, ctx.proj.id);
  const existingByPath = new Map(existingFiles.map(x => [P.normPath(x.path || x.name), x]));
  let n = 0;
  for (const f of fileList) {
    try {
      const rel = P.normPath(f.webkitRelativePath ? stripTopFolder(f.webkitRelativePath) : (f.path || f.name));
      const buf = f.file ? await f.file.arrayBuffer() : await f.arrayBuffer();
      const ex = existingByPath.get(rel);
      if (ex) {
        const r = await P.updateFileSource(ctx.store, ex.id, new Uint8Array(buf), opts);
        n += r.count;
        toast(`${f.name}: updated (${r.count} lines, ${r.kept} kept)`);
      } else {
        const r = await P.addFile(ctx.store, ctx.proj.id, f.name, new Uint8Array(buf), { ...opts, path: rel });
        n += r.count;
        toast(`${f.name}: ${r.count} lines` + (r.skipped.length ? ` (-${r.skipped.length} noise)` : ''));
      }
    } catch (e) {
      toastError(`${f.name}: ${e.message}`);
      console.error(e);
    }
  }
  markQcDirty();
  ctx.proj = await P.ensureMigrated(ctx.store, ctx.proj.id);
  if (n && fileList.length === 1) S.tab = 'edit';
  await render();
}

async function runFolderBatchUI(rawItems, opts, progHolder) {
  const ac = new AbortController();
  const pb = createProgressBox(progHolder, 'Preparing folder files...', { cancelable: true, onCancel: () => ac.abort() });
  try {
    const summary = await P.importFolderBatch(ctx.store, ctx.proj.id, rawItems, {
      ...opts,
      txtHint: 'auto',
      onDuplicate: 'update',
      signal: ac.signal,
      onProgress: ({ index, total, path }) => {
        const pct = total ? (index / total) * 100 : 0;
        pb.update(pct, `${opts.dryRun ? '[Dry-Run] ' : ''}${index}/${total} · ${path}`);
      }
    });
    S.lastSummary = summary;
    markQcDirty();
    ctx.proj = await P.ensureMigrated(ctx.store, ctx.proj.id);
    await render();
  } catch (err) {
    pb.clear();
    toastError('Folder import failed: ' + err.message);
    console.error(err);
  }
}

async function writeFilesToDirectory(filesToExport, progHolder) {
  if (!filesToExport.length) return toast('No files to export');
  if (typeof window.showDirectoryPicker !== 'function') {
    toast('File System Access API not supported in this browser — use Download All (.zip)');
    return;
  }
  let dirHandle = null;
  try {
    const saved = await ctx.store.get('handles', ctx.proj.id);
    if (saved && saved.dirHandle) {
      const perm = await saved.dirHandle.requestPermission({ mode: 'readwrite' });
      if (perm === 'granted') dirHandle = saved.dirHandle;
    }
  } catch (e) { /* ignore */ }
  if (!dirHandle) {
    try {
      dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
      await ctx.store.put('handles', { id: ctx.proj.id, dirHandle, updatedAt: Date.now() });
    } catch (e) { return; }
  }
  if (!S.writeSubfolder) {
    const ok = await confirmModal({
      title: 'WRITE DIRECTLY WITHOUT output/?',
      message: 'Write directly to the selected folder without an "output/" subfolder?\n\nExisting files with the same name will be overwritten.',
      confirmLabel: 'Write Directly',
      danger: true
    });
    if (!ok) return;
  }
  const ac = new AbortController();
  const pb = createProgressBox(progHolder, 'Preparing output folder...', { cancelable: true, onCancel: () => ac.abort() });
  try {
    let rootTarget = dirHandle;
    if (S.writeSubfolder) {
      rootTarget = await dirHandle.getDirectoryHandle('output', { create: true });
    }
    let written = 0, verifyFails = 0;
    for (let i = 0; i < filesToExport.length; i++) {
      if (ac.signal.aborted) break;
      const f = filesToExport[i];
      pb.update(((i + 1) / filesToExport.length) * 100, `Writing ${i + 1}/${filesToExport.length} · ${f.path || f.name}`);
      await new Promise(r => setTimeout(r, 0));
      const r = await P.repackFile(ctx.store, f.id, repackOpts());
      if (r.verifyOk === false) { verifyFails++; continue; }
      const parts = P.normPath(r.path || r.name).split('/');
      let curDir = rootTarget;
      for (let d = 0; d < parts.length - 1; d++) {
        curDir = await curDir.getDirectoryHandle(parts[d], { create: true });
      }
      const fh = await curDir.getFileHandle(parts[parts.length - 1], { create: true });
      const writable = await fh.createWritable();
      await writable.write(r.bytes);
      await writable.close();
      written++;
    }
    pb.clear();
    toast(`${written} files written to ${S.writeSubfolder ? 'output/' : 'folder'}` + (verifyFails ? ` (${verifyFails} failed verification skipped)` : '') + (ac.signal.aborted ? ' (cancelled)' : ''));
    await render();
  } catch (err) {
    pb.clear();
    toastError('Write to folder failed: ' + err.message);
    console.error(err);
  }
}

async function exportFilesAsZip(targetFiles, zipName, progHolder) {
  if (!targetFiles.length) return toast('No files to export');
  const pb = progHolder ? createProgressBox(progHolder, `Repacking 0/${targetFiles.length} files...`) : null;
  try {
    const writer = createZipWriter();
    const verifyWarnFiles = [];
    for (let i = 0; i < targetFiles.length; i++) {
      const f = targetFiles[i];
      if (pb) pb.update(((i + 1) / targetFiles.length) * 100, `Repacking ${i + 1}/${targetFiles.length} · ${f.path || f.name}`);
      if (i % 5 === 0) await new Promise(r => setTimeout(r, 0));
      const r = await P.repackFile(ctx.store, f.id, repackOpts());
      if (r.verifyOk === false) verifyWarnFiles.push(f.path || f.name);
      writer.add(r.path || r.name, r.bytes);
    }
    if (pb) pb.clear();
    download(zipName, writer.toBlob(), 'application/zip');
    if (verifyWarnFiles.length) {
      toastError(`Warning: ${verifyWarnFiles.length} file(s) failed self-verification`);
    } else {
      toast(`Exported ${targetFiles.length} files (.zip)`);
    }
  } catch (err) {
    if (pb) pb.clear();
    toastError('Repack ZIP failed: ' + err.message);
    console.error(err);
  }
}

export async function renderFiles(v) {
  const flt = h('input', { type: 'checkbox', checked: S.vntpFilter, onchange: () => { S.vntpFilter = flt.checked; } });
  const scnLangSel = h('select', {
    class: 'archive-sel',
    title: 'Target language slot for multi-language Kirikiri .scn files (falls back to Slot 0 on single-language files)',
    onchange: () => { S.scnLang = parseInt(scnLangSel.value, 10) || 0; }
  },
    h('option', { value: '0', selected: S.scnLang === 0 }, 'SCN Lang: Slot 0 (JP / Default)'),
    h('option', { value: '1', selected: S.scnLang === 1 }, 'SCN Lang: Slot 1 (EN / Lang 2)'),
    h('option', { value: '2', selected: S.scnLang === 2 }, 'SCN Lang: Slot 2 (CN / Lang 3)'),
    h('option', { value: '3', selected: S.scnLang === 3 }, 'SCN Lang: Slot 3 (Lang 4)')
  );
  const astLangSel = h('select', {
    class: 'archive-sel',
    title: 'Target language mode for Artemis .ast files (Overwrite ja or Multi-Lang en/id keeping ja intact)',
    onchange: () => { S.astLang = astLangSel.value || 'ja'; }
  },
    h('option', { value: 'ja', selected: S.astLang === 'ja' }, 'AST Lang: Overwrite ja'),
    h('option', { value: 'en', selected: S.astLang === 'en' }, 'AST Lang: Multi-Lang en'),
    h('option', { value: 'id', selected: S.astLang === 'id' }, 'AST Lang: Multi-Lang id')
  );
  const progHolder = h('div');

  const input = h('input', {
    type: 'file',
    multiple: true,
    hidden: true,
    onchange: () => {
      const list = [...input.files]; input.value = '';
      if (!list.length) return;
      addSingleOrMultiFiles(list, { txtHint: 'auto', vntpFilter: flt.checked, scnLang: S.scnLang, astLang: S.astLang });
    }
  });

  const dirInput = h('input', {
    type: 'file',
    webkitdirectory: true,
    multiple: true,
    hidden: true,
    onchange: () => {
      const list = [...dirInput.files].map(f => ({
        name: f.name,
        path: f.webkitRelativePath ? stripTopFolder(f.webkitRelativePath) : f.name,
        file: f
      }));
      dirInput.value = '';
      if (!list.length) return;
      runFolderBatchUI(list, { vntpFilter: flt.checked, scnLang: S.scnLang, astLang: S.astLang, dryRun: false }, progHolder);
    }
  });

  const dryDirInput = h('input', {
    type: 'file',
    webkitdirectory: true,
    multiple: true,
    hidden: true,
    onchange: () => {
      const list = [...dryDirInput.files].map(f => ({
        name: f.name,
        path: f.webkitRelativePath ? stripTopFolder(f.webkitRelativePath) : f.name,
        file: f
      }));
      dryDirInput.value = '';
      if (!list.length) return;
      runFolderBatchUI(list, { vntpFilter: flt.checked, scnLang: S.scnLang, astLang: S.astLang, dryRun: true }, progHolder);
    }
  });

  const drop = h('label', { class: 'drop' }, input,
    h('div', {}, h('b', {}, 'Drop script files or a folder here'), ' or click to browse')
  );
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', async e => {
    e.preventDefault(); drop.classList.remove('over');
    const { items, isFolder } = await collectDroppedItems(e.dataTransfer);
    if (!items.length) return;
    if (isFolder || items.length > 3) {
      await runFolderBatchUI(items, { vntpFilter: flt.checked, scnLang: S.scnLang, astLang: S.astLang, dryRun: false }, progHolder);
    } else {
      await addSingleOrMultiFiles(items, { txtHint: 'auto', vntpFilter: flt.checked, scnLang: S.scnLang, astLang: S.astLang });
    }
  });

  const fmtPop = h('div', { class: 'prog-box', hidden: !S.showFormatsPop, style: 'margin-top:0;margin-bottom:10px' },
    h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:6px' },
      h('b', { style: 'font:600 12px var(--mono);color:var(--amber);letter-spacing:.6px' }, 'SUPPORTED SCRIPT ENGINES & FORMATS'),
      h('button', { class: 'sm', onclick: () => { S.showFormatsPop = false; fmtPop.hidden = true; fmtBtn.className = 'chip'; } }, '×')
    ),
    h('div', { class: 'opt-group' },
      h('span', { class: 'badge k-dialog' }, 'Kirikiri / KAG: .ks · .txt · .scn (PSB / MDF)'),
      h('span', { class: 'badge k-dialog' }, 'Artemis Engine: .ast · .txt'),
      h('span', { class: 'badge k-narasi' }, 'VNTextPatch: .json')
    )
  );
  const fmtBtn = h('button', {
    class: 'chip' + (S.showFormatsPop ? ' on' : ''),
    title: 'View supported Visual Novel engines and script formats',
    onclick: () => {
      S.showFormatsPop = !S.showFormatsPop;
      fmtPop.hidden = !S.showFormatsPop;
      fmtBtn.className = 'chip' + (S.showFormatsPop ? ' on' : '');
    }
  }, '? Formats');

  v.append(
    drop,
    h('div', { class: 'archive-bar' },
      h('div', { class: 'row archive-actions' },
        h('button', { class: 'pri', onclick: () => dirInput.click() }, 'Select Folder'),
        h('button', { onclick: () => input.click() }, 'Add Files'),
        h('button', { onclick: () => dryDirInput.click(), title: 'Test all files in a folder and view logs without saving' }, 'Dry-Run Folder'),
        fmtBtn
      ),
      h('div', { class: 'row archive-opts' },
        scnLangSel,
        astLangSel,
        h('label', { class: 'pill-chk', title: 'For VNTP .json files: skip repeated chapter/bookmark labels (3+ occurrences)' }, flt, 'Filter repeated bookmarks (VNTP .json)')
      ),
      dirInput, dryDirInput
    ),
    fmtPop,
    progHolder
  );

  if (S.lastSummary) {
    const sm = S.lastSummary;
    const firstProb = (sm.results || []).find(r => r.log && (r.status === 'error' || r.status === 'warn' || r.entryCount === 0));
    v.append(h('div', { class: 'prog-box' },
      h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:4px' },
        h('b', {}, sm.dryRun ? 'Folder Dry-Run Summary (Not Saved)' : 'Folder Import Summary'),
        h('div', { class: 'row', style: 'margin:0' },
          firstProb ? h('button', { class: 'sm', onclick: () => openLogModal({ name: firstProb.name, path: firstProb.path, kind: firstProb.kind || 'scn', entryCount: firstProb.entryCount, importLog: firstProb.log }) }, 'View First Flagged Log') : null,
          h('button', { class: 'sm pri', onclick: () => {
            const txt = P.formatFolderSummary(sm, ctx.proj.name);
            download((ctx.proj.name.replace(/[^\w.-]+/g, '_') || 'vien_tool') + '_folder_summary.txt', new TextEncoder().encode(txt), 'text/plain;charset=utf-8');
          } }, 'Download Summary (.txt)'),
          h('button', { class: 'sm', onclick: () => { S.lastSummary = null; render(); } }, 'Close')
        )
      ),
      h('div', { class: 'dim' },
        `${sm.importedFiles} new · ${sm.updatedFiles} updated · ${sm.totalEntries} lines · `,
        h('span', { class: 'ok' }, `${sm.okCount} OK`), ' · ',
        h('span', { class: 'warn' }, `${sm.warnCount} warnings (${sm.zeroEntryFiles.length} empty)`), ' · ',
        h('span', { class: 'err' }, `${sm.errorCount} failed`),
        sm.skippedNonScript ? ` · ${sm.skippedNonScript} non-script skipped` : '',
        sm.skippedNonVntpJson && sm.skippedNonVntpJson.length ? ` · ${sm.skippedNonVntpJson.length} non-VNTP JSON skipped` : ''
      )
    ));
  }

  let files = await P.listFiles(ctx.store, ctx.proj.id);
  if (!files.length) return;

  const filterInput = h('input', { class: 'grow', placeholder: 'Filter files or folder paths...', value: S.fileFilter });
  const tableHolder = h('div');

  const onlyTransChk = h('input', { type: 'checkbox', checked: S.onlyTranslatedZip, onchange: () => { S.onlyTranslatedZip = onlyTransChk.checked; } });
  const subChk = h('input', { type: 'checkbox', checked: S.writeSubfolder, onchange: () => { S.writeSubfolder = subChk.checked; } });
  const hasFsApi = typeof window.showDirectoryPicker === 'function';

  const getExportTargets = () => S.onlyTranslatedZip
    ? files.filter(f => f.stats && (f.stats.total - f.stats.todo) > 0)
    : files;

  const dlZipBtn = h('button', { class: 'pri' }, 'Download All (.zip)');
  const writeDirBtn = h('button', {
    disabled: !hasFsApi,
    title: hasFsApi ? 'Write repacked files directly to disk folder' : 'Browser does not support File System Access API; use Download All (.zip)'
  }, 'Write to Folder');
  const exportTxtBtn = h('button', {}, 'Export Translations (.txt)');
  const reparseBtn = h('button', {
    title: 'Re-extract all already-uploaded files with the latest parser (e.g. to pull new SCN choices) without re-uploading or losing translations'
  }, 'Re-parse All Files');
  const deleteAllBtn = h('button', {
    class: 'danger sm',
    title: 'Delete all script files and their translations from this project'
  }, 'Delete All Files');

  const bulkActionBtns = [dlZipBtn, writeDirBtn, exportTxtBtn, reparseBtn, deleteAllBtn];

  const renderFileTree = () => {
    const fltStr = S.fileFilter.trim().toLowerCase();
    const shownFiles = fltStr ? files.filter(f => (f.path || f.name).toLowerCase().includes(fltStr)) : files;
    const tbody = h('tbody');

    const groups = new Map();
    for (const f of shownFiles) {
      const dir = P.dirName(f.path || f.name) || '';
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir).push(f);
    }
    const hasFolders = [...groups.keys()].some(Boolean);
    if (hasFolders && files.length > 30 && !S._dirsInit) {
      S._dirsInit = true;
      const dKeys = [...groups.keys()].filter(Boolean);
      for (let i = 1; i < dKeys.length; i++) S.collapsedDirs.add(dKeys[i]);
    }

    for (const [dir, gFiles] of groups) {
      if (hasFolders && dir) {
        const isCollapsed = S.collapsedDirs.has(dir);
        let dirDone = 0, dirTotal = 0;
        for (const f of gFiles) {
          const fs = f.stats || { total: f.entryCount || 0, todo: f.entryCount || 0 };
          dirTotal += fs.total || 0;
          dirDone += (fs.total || 0) - (fs.todo || 0);
        }
        const zipFolderBtn = h('button', {
          class: 'sm',
          onclick: () => withBusy(zipFolderBtn, 'Zipping...', () => exportFilesAsZip(gFiles, `${dir.replace(/[^\w.-]+/g, '_')}_repack.zip`, progHolder))
        }, 'ZIP Folder');
        tbody.append(h('tr', {
          class: 'folder-hdr',
          onclick: () => {
            if (S.collapsedDirs.has(dir)) S.collapsedDirs.delete(dir);
            else S.collapsedDirs.add(dir);
            renderFileTree();
          }
        },
          h('td', { class: 'file-cell' }, `${isCollapsed ? '+' : '−'} ${dir}/`, h('span', { class: 'dim', style: 'font-weight:normal;margin-left:8px' }, `${gFiles.length} files · ${dirDone}/${dirTotal} translated`)),
          h('td', { class: 'file-act', onclick: e => e.stopPropagation() },
            h('button', { class: 'sm', onclick: () => { applyScope('dir:' + dir); S.page = 1; S.tab = 'edit'; render(); } }, 'Open in Backlog'), ' ',
            zipFolderBtn
          )
        ));
        if (isCollapsed) continue;
      }

      for (const f of gFiles) {
        const fs = f.stats || { total: f.entryCount || 0, todo: f.entryCount || 0 };
        const tr = Math.max(0, (fs.total || 0) - (fs.todo || 0));
        const dotStatus = f.exportStatus === 'error' || f.logStatus === 'error' ? 'error'
          : (f.exportStatus === 'warn' || f.logStatus === 'warn' || (f.kind === 'scn' && fs.total === 0)) ? 'warn' : 'ok';

        const repackBtn = h('button', { class: 'sm' }, 'Repack');
        const deleteBtn = h('button', { class: 'sm danger' }, 'Delete');
        repackBtn.onclick = () => withBusy(repackBtn, 'Repacking...', async () => {
          try {
            const r = await P.repackFile(ctx.store, f.id, repackOpts());
            files = await P.listFiles(ctx.store, ctx.proj.id);
            if (r.verifyOk === false) {
              toastError('Repack failed verification — check log');
              const fullFile = await ctx.store.get('files', f.id);
              openLogModal(fullFile || f, true);
              renderFileTree();
              return;
            }
            download(r.name, r.bytes);
            toast(`${r.name}: ${r.translated} lines`);
            renderFileTree();
          } catch (e) {
            toastError('Repack failed: ' + e.message);
            console.error(e);
          }
        }, { disableAll: [deleteBtn] });

        deleteBtn.onclick = async () => {
          const ok = await confirmModal({
            title: 'DELETE SCRIPT FILE',
            message: `Remove "${f.path || f.name}" (${f.entryCount || 0} lines) and all its translations?\n\nThis action cannot be undone.`,
            confirmLabel: 'Delete File',
            danger: true
          });
          if (!ok) return;
          await withBusy(deleteBtn, 'Deleting...', async () => {
            const pb = createProgressBox(progHolder, `Deleting ${f.path || f.name}...`);
            try {
              await P.removeFile(ctx.store, f.id, {
                onProgress: ({ deleted, total }) => {
                  if (total > 0) pb.update((deleted / total) * 100, `Deleting ${f.path || f.name} (${deleted}/${total} lines)...`);
                }
              });
              pb.clear();
              markQcDirty();
              ctx.proj = await P.ensureMigrated(ctx.store, ctx.proj.id);
              const freshFiles = await P.listFiles(ctx.store, ctx.proj.id);
              sanitizeScope(freshFiles);
              toast(`Deleted "${f.path || f.name}"`);
              await render();
            } catch (err) {
              pb.clear();
              toastError('Delete file failed: ' + err.message);
              console.error(err);
            }
          }, { disableAll: [repackBtn, ...bulkActionBtns] });
        };

        tbody.append(h('tr', {},
          h('td', { class: 'file-cell' + (hasFolders && dir ? ' file-indent' : '') },
            h('span', { class: 'dot ' + dotStatus, title: `Log status: ${dotStatus.toUpperCase()}` }),
            h('b', { class: 'file-name' }, f.name),
            f.path && f.path !== f.name ? h('span', { class: 'dim file-path' }, f.path) : null,
            h('div', { class: 'dim' }, `${KIND_LABEL[f.kind] || f.kind} · ${tr}/${f.entryCount} translated` + (f.meta && f.meta.strategy ? ` · ${f.meta.strategy}` : '') + (f.meta && f.meta.scnLangCount > 1 ? ` · Lang ${f.meta.scnLang}/${f.meta.scnLangCount}` : '') + (f.kind === 'ast' && f.meta && f.meta.astLang && f.meta.astLang !== 'ja' ? ` · AST: ${f.meta.astLang}` : ''))
          ),
          h('td', { class: 'file-act' },
            h('button', { class: 'sm', onclick: async () => {
              const fullFile = await ctx.store.get('files', f.id);
              openLogModal(fullFile || f, false);
            } }, 'Log'), ' ',
            repackBtn, ' ',
            deleteBtn
          )
        ));
      }
    }
    tableHolder.replaceChildren(h('table', { class: 'archive-table' }, tbody));
  };

  dlZipBtn.onclick = () => withBusy(dlZipBtn, 'Repacking...', async () => {
    await exportFilesAsZip(getExportTargets(), (ctx.proj.name.replace(/[^\w.-]+/g, '_') || 'vien_tool') + '_repack.zip', progHolder);
    files = await P.listFiles(ctx.store, ctx.proj.id);
    renderFileTree();
  }, { disableAll: [writeDirBtn, reparseBtn, deleteAllBtn] });

  writeDirBtn.onclick = () => withBusy(writeDirBtn, 'Writing...', () => writeFilesToDirectory(getExportTargets(), progHolder), {
    disableAll: [dlZipBtn, reparseBtn, deleteAllBtn]
  });

  exportTxtBtn.onclick = () => withBusy(exportTxtBtn, 'Exporting...', async () => {
    try {
      const t = await P.exportTranslations(ctx.store, ctx.proj.id);
      if (!t) return toast('No translations yet');
      download((ctx.proj.name.replace(/[^\w.-]+/g, '_') || 'vien_tool') + '_translations.txt', new TextEncoder().encode(t), 'text/plain');
      toast('Translations exported (.txt)');
    } catch (err) {
      toastError('Export translations failed: ' + err.message);
      console.error(err);
    }
  });

  reparseBtn.onclick = () => withBusy(reparseBtn, 'Re-parsing...', async () => {
    if (!files.length) return toast('No files to re-parse');
    const pb = createProgressBox(progHolder, 'Re-parsing stored files...');
    try {
      const r = await P.reparseStoredFiles(ctx.store, ctx.proj.id, {
        scnLang: S.scnLang,
        astLang: S.astLang,
        onProgress: p => {
          pb.update((p.index / p.total) * 100, `Re-parsing (${p.index}/${p.total}): ${p.name}`);
        }
      });
      pb.clear();
      markQcDirty();
      ctx.proj = await P.ensureMigrated(ctx.store, ctx.proj.id);
      toast(`Re-parsed ${r.updatedFiles} files (+${r.addedLines} new choice/lines, ${r.keptLines} translations kept)`);
      await render();
    } catch (err) {
      pb.clear();
      toastError('Re-parse failed: ' + err.message);
      console.error(err);
    }
  }, { disableAll: [dlZipBtn, writeDirBtn, exportTxtBtn, deleteAllBtn] });

  deleteAllBtn.onclick = async () => {
    if (!files.length) return toast('No files to delete');
    const fileCount = files.length;
    const totalLines = (ctx.proj && ctx.proj.stats && ctx.proj.stats.total) || 0;
    const ok = await confirmModal({
      title: 'DELETE ALL FILES',
      message: `Delete all ${fileCount} script files (${totalLines} lines) and their translations from project "${ctx.proj.name}"?\n\nThis action cannot be undone.`,
      confirmLabel: 'Delete All Files',
      danger: true
    });
    if (!ok) return;
    await withBusy(deleteAllBtn, 'Deleting...', async () => {
      const pb = createProgressBox(progHolder, `Deleting all ${fileCount} files...`);
      try {
        await P.removeAllFiles(ctx.store, ctx.proj.id, {
          onProgress: ({ deleted, total }) => {
            if (total > 0) pb.update((deleted / total) * 100, `Deleting entries (${deleted}/${total})...`);
          }
        });
        pb.clear();
        markQcDirty();
        applyScope('');
        S.fileFilter = '';
        S.batchFrom = null;
        S.page = 1;
        S.qcPage = 1;
        S.lastSummary = null;
        S.collapsedDirs.clear();
        S._dirsInit = false;
        ctx.proj = await P.ensureMigrated(ctx.store, ctx.proj.id);
        toast(`All ${fileCount} files deleted`);
        await render();
      } catch (err) {
        pb.clear();
        toastError('Delete all files failed: ' + err.message);
        console.error(err);
      }
    }, { disableAll: [dlZipBtn, writeDirBtn, exportTxtBtn, reparseBtn] });
  };

  filterInput.addEventListener('input', () => { S.fileFilter = filterInput.value; renderFileTree(); });
  renderFileTree();

  v.append(
    h('div', { class: 'panel-card archive-bulk', style: 'padding:10px 12px;margin-bottom:10px' },
      h('div', { class: 'row archive-bulk-btns' },
        dlZipBtn,
        writeDirBtn,
        exportTxtBtn,
        reparseBtn
      ),
      h('div', { class: 'row archive-bulk-opts', style: 'margin-bottom:0' },
        h('label', { class: 'pill-chk' }, onlyTransChk, 'Translated files only'),
        hasFsApi ? h('label', { class: 'pill-chk' }, subChk, 'Write to output/') : null,
        deleteAllBtn
      )
    ),
    files.length > 4 ? h('div', { class: 'row' }, filterInput) : null,
    tableHolder
  );
}
