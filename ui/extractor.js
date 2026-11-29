// ui/extractor.js – 00 UNPACKER (Game Archive Inspector, Extractor, 1-Click Script Import, & Patch Archive Builder).
// Uses RandomAccessSource (File.slice) via core/archives/index.js so multi-GB .pfs / .xp3 archives open instantly without OOM.
import * as P from '../core/project.js';
import { createBlobSource, inspectArchive, extractArchiveEntry, packArchive } from '../core/archives/index.js';
import { createZipWriter } from '../core/zip.js';
import { h, toast, toastError, download, withBusy, createProgressBox } from './dom.js';
import { ctx, S, markQcDirty, openProject, render } from './state.js';

const EXT_PAGE = 100;
const SCRIPT_RE = /\.(?:ast|scn|ks|txt|json)$/i;
const IMAGE_RE = /\.(?:png|jpg|jpeg|webp|bmp|tlg|tga|dds|psb|pimg)$/i;
const AUDIO_RE = /\.(?:ogg|wav|mp3|opus|flac|m4a|wma)$/i;

function classifyEntry(path) {
  if (SCRIPT_RE.test(path)) return 'script';
  if (IMAGE_RE.test(path)) return 'image';
  if (AUDIO_RE.test(path)) return 'audio';
  return 'other';
}

function fmtSize(n) {
  if (n == null) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(2)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}

function baseFileName(p) {
  const s = String(p || '').replace(/\\/g, '/');
  const i = s.lastIndexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}

const repackOpts = () => ({
  textOut: 'keep',
  wrapSep: (ctx.proj && ctx.proj.settings && ctx.proj.settings.wrapSep) || 'auto',
  wrapSepCustom: (ctx.proj && ctx.proj.settings && ctx.proj.settings.wrapSepCustom) || '',
  rt2AsSpace: !!(ctx.proj && ctx.proj.settings && (ctx.proj.settings.wrapSep === 'rt2' || ctx.proj.settings.rt2AsSpace))
});

export async function renderExtractor(v) {
  if (!ctx.ext) {
    ctx.ext = {
      source: null,
      info: null,
      filterKind: 'all',
      q: '',
      page: 1,
      selected: new Set(),
      patchFmt: 'pfs8',
      patchOnlyTranslated: true
    };
  }
  const E = ctx.ext;
  const progHolder = h('div');

  const openArchiveFile = async (file) => {
    if (!file) return;
    const pb = createProgressBox(progHolder, `Inspecting "${file.name}" (${fmtSize(file.size)})...`);
    try {
      const source = createBlobSource(file, file.name);
      const info = await inspectArchive(source, file.name);
      pb.clear();
      E.source = source;
      E.info = info;
      E.filterKind = 'all';
      E.q = '';
      E.page = 1;
      E.selected = new Set();
      if (info.kind === 'pfs') E.patchFmt = info.version === 'pf6' ? 'pfs6' : 'pfs8';
      else if (info.kind === 'xp3') E.patchFmt = 'xp3';
      toast(`Opened ${file.name}: ${info.entries.length} files (${info.version})`);
      await render();
    } catch (err) {
      pb.clear();
      toastError('Open archive failed: ' + err.message);
      console.error(err);
    }
  };

  const arcInp = h('input', {
    type: 'file',
    accept: '.pfs,.000,.001,.xp3,*/*',
    hidden: true,
    onchange: () => {
      const f = arcInp.files && arcInp.files[0];
      arcInp.value = '';
      if (f) openArchiveFile(f);
    }
  });

  const drop = h('label', { class: 'drop' }, arcInp,
    h('div', {},
      h('b', {}, 'Drop a game archive (.pfs / .pfs.000 / .xp3) here'),
      ' or click to open (streaming random-access, multi-GB safe)'
    )
  );
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => {
    e.preventDefault();
    drop.classList.remove('over');
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) openArchiveFile(f);
  });

  // Top bar if opened in standalone mode (no project loaded yet)
  if (!ctx.proj) {
    v.append(h('div', { class: 'row', style: 'justify-content:space-between' },
      h('b', { style: 'font:700 12px var(--mono);color:var(--amber);letter-spacing:1px' }, 'STANDALONE // GAME ARCHIVE UNPACKER & PATCH BUILDER'),
      h('button', { class: 'sm', onclick: () => { S.tab = 'edit'; render(); } }, '← Back to Projects')
    ));
  }

  v.append(drop, progHolder);

  // ── Section 1: Opened Archive Inspector & Extractor ────────────────────
  if (E.info && E.source) {
    const info = E.info;
    const counts = { all: info.entries.length, script: 0, image: 0, audio: 0, other: 0 };
    for (const ent of info.entries) counts[classifyEntry(ent.path)]++;

    const getFiltered = () => {
      const qLow = E.q.trim().toLowerCase();
      return info.entries.filter(ent => {
        if (E.filterKind !== 'all' && classifyEntry(ent.path) !== E.filterKind) return false;
        if (qLow && !ent.path.toLowerCase().includes(qLow)) return false;
        return true;
      });
    };

    const listHolder = h('div');
    const selInfo = h('span', { class: 'badge' }, '');
    const qInp = h('input', { class: 'grow', placeholder: 'Filter archive paths (e.g. script/, .ast, .scn)...', value: E.q });

    const scnLangSel = h('select', { class: 'archive-sel', onchange: () => { S.scnLang = parseInt(scnLangSel.value, 10) || 0; } },
      h('option', { value: '0', selected: S.scnLang === 0 }, 'SCN Lang: Slot 0'),
      h('option', { value: '1', selected: S.scnLang === 1 }, 'SCN Lang: Slot 1'),
      h('option', { value: '2', selected: S.scnLang === 2 }, 'SCN Lang: Slot 2'),
      h('option', { value: '3', selected: S.scnLang === 3 }, 'SCN Lang: Slot 3')
    );
    const astLangSel = h('select', { class: 'archive-sel', onchange: () => { S.astLang = astLangSel.value || 'ja'; } },
      h('option', { value: 'ja', selected: S.astLang === 'ja' }, 'AST: Overwrite ja'),
      h('option', { value: 'en', selected: S.astLang === 'en' }, 'AST: Multi-Lang en'),
      h('option', { value: 'id', selected: S.astLang === 'id' }, 'AST: Multi-Lang id')
    );

    const extractZipBtn = h('button', { class: 'pri' }, 'Extract Selected (.zip)');
    const importScriptsBtn = h('button', {}, ctx.proj ? 'Import Scripts to Project' : 'Import Scripts as New Project');
    const closeArcBtn = h('button', { class: 'sm danger chip-right', onclick: () => { E.source = null; E.info = null; E.selected.clear(); render(); } }, 'Close Archive');

    const updateSelBadge = () => {
      selInfo.textContent = E.selected.size ? `${E.selected.size} SELECTED` : `${info.entries.length} FILES`;
      extractZipBtn.textContent = E.selected.size ? `Extract Selected (${E.selected.size}) (.zip)` : 'Extract Filtered (.zip)';
    };

    extractZipBtn.onclick = () => withBusy(extractZipBtn, 'Extracting...', async () => {
      const targets = E.selected.size
        ? info.entries.filter(ent => E.selected.has(ent.index))
        : getFiltered();
      if (!targets.length) return toast('No files to extract');
      const ac = new AbortController();
      const pb = createProgressBox(progHolder, `Extracting 0/${targets.length}...`, { cancelable: true, onCancel: () => ac.abort() });
      try {
        const writer = createZipWriter();
        let ok = 0, failed = 0;
        for (let i = 0; i < targets.length; i++) {
          if (ac.signal.aborted) break;
          const ent = targets[i];
          pb.update(((i + 1) / targets.length) * 100, `Extracting ${i + 1}/${targets.length} · ${ent.path}`);
          if (i % 5 === 0) await new Promise(r => setTimeout(r, 0));
          try {
            const bytes = await extractArchiveEntry(E.source, info, ent);
            writer.add(ent.path, bytes);
            ok++;
          } catch (err) {
            failed++;
            console.error(ent.path, err);
          }
        }
        pb.clear();
        if (!ok) return toastError('No files extracted' + (failed ? ` (${failed} failed)` : ''));
        const zipBase = (info.name || 'archive').replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_');
        download(`${zipBase}_extracted.zip`, writer.toBlob(), 'application/zip');
        toast(`Extracted ${ok} file(s) (.zip)` + (failed ? ` · ${failed} failed` : '') + (ac.signal.aborted ? ' (cancelled)' : ''));
      } catch (err) {
        pb.clear();
        toastError('Extract failed: ' + err.message);
        console.error(err);
      }
    }, { disableAll: [importScriptsBtn] });

    importScriptsBtn.onclick = () => withBusy(importScriptsBtn, 'Importing...', async () => {
      const pool = E.selected.size
        ? info.entries.filter(ent => E.selected.has(ent.index) && SCRIPT_RE.test(ent.path))
        : info.entries.filter(ent => SCRIPT_RE.test(ent.path));
      if (!pool.length) return toast('No supported script files (.ast/.scn/.ks/.txt/.json) found in selection');
      const ac = new AbortController();
      const pb = createProgressBox(progHolder, `Extracting & importing 0/${pool.length} scripts...`, { cancelable: true, onCancel: () => ac.abort() });
      try {
        let targetProj = ctx.proj;
        if (!targetProj) {
          const autoName = (info.name || 'Archive Project').replace(/\.(?:pfs(?:\.\d+)?|xp3)$/i, '');
          targetProj = await P.createProject(ctx.store, autoName);
          ctx.proj = targetProj;
        }
        const rawItems = pool.map(ent => ({
          name: baseFileName(ent.path),
          path: ent.path,
          getBytes: () => extractArchiveEntry(E.source, info, ent)
        }));
        const summary = await P.importFolderBatch(ctx.store, targetProj.id, rawItems, {
          txtHint: 'auto',
          vntpFilter: S.vntpFilter,
          scnLang: S.scnLang,
          astLang: S.astLang,
          onDuplicate: 'update',
          signal: ac.signal,
          onProgress: ({ index, total, path }) => {
            pb.update((index / total) * 100, `Importing ${index}/${total} · ${path}`);
          }
        });
        pb.clear();
        S.lastSummary = summary;
        markQcDirty();
        toast(`Imported ${summary.importedFiles + summary.updatedFiles} scripts (${summary.totalEntries} lines)`);
        await openProject(targetProj.id);
      } catch (err) {
        pb.clear();
        toastError('Import scripts failed: ' + err.message);
        console.error(err);
      }
    }, { disableAll: [extractZipBtn] });

    const chipBar = h('div', { class: 'row' });
    const paintChips = () => {
      const defs = [
        ['all', `All (${counts.all})`],
        ['script', `Scripts (${counts.script})`],
        ['image', `Images (${counts.image})`],
        ['audio', `Audio (${counts.audio})`],
        ['other', `Other (${counts.other})`]
      ];
      chipBar.replaceChildren(
        ...defs.map(([k, lbl]) => h('button', {
          class: 'chip' + (E.filterKind === k ? ' on' : ''),
          onclick: () => { E.filterKind = k; E.page = 1; paintChips(); paintTable(); }
        }, lbl)),
        h('button', {
          class: 'sm chip-right',
          onclick: () => {
            const flt = getFiltered();
            for (const ent of flt) E.selected.add(ent.index);
            updateSelBadge();
            paintTable();
          }
        }, 'Select Filtered'),
        h('button', {
          class: 'sm',
          onclick: () => { E.selected.clear(); updateSelBadge(); paintTable(); }
        }, 'Clear')
      );
    };

    const paintTable = () => {
      updateSelBadge();
      const filtered = getFiltered();
      const totalPages = Math.max(1, Math.ceil(filtered.length / EXT_PAGE));
      if (E.page > totalPages) E.page = totalPages;
      const start = (E.page - 1) * EXT_PAGE;
      const slice = filtered.slice(start, start + EXT_PAGE);

      const pageChk = h('input', {
        type: 'checkbox',
        class: 'ext-chk',
        checked: slice.length > 0 && slice.every(ent => E.selected.has(ent.index)),
        onchange: () => {
          if (pageChk.checked) slice.forEach(ent => E.selected.add(ent.index));
          else slice.forEach(ent => E.selected.delete(ent.index));
          updateSelBadge();
          paintTable();
        }
      });

      const tbody = h('tbody');
      for (const ent of slice) {
        const chk = h('input', {
          type: 'checkbox',
          class: 'ext-chk',
          checked: E.selected.has(ent.index),
          onchange: () => {
            if (chk.checked) E.selected.add(ent.index);
            else E.selected.delete(ent.index);
            updateSelBadge();
          }
        });
        const dlBtn = h('button', { class: 'sm' }, 'Extract');
        dlBtn.onclick = () => withBusy(dlBtn, '...', async () => {
          try {
            const bytes = await extractArchiveEntry(E.source, info, ent);
            download(baseFileName(ent.path), bytes);
            toast(`Extracted ${baseFileName(ent.path)} (${fmtSize(bytes.length)})`);
          } catch (err) {
            toastError('Extract failed: ' + err.message);
          }
        });
        const kindTag = classifyEntry(ent.path);
        const badgeCls = kindTag === 'script' ? 'k-dialog' : (kindTag === 'image' ? 'k-choice' : 'k-narasi');
        tbody.append(h('tr', {},
          h('td', { style: 'width:28px' }, chk),
          h('td', { class: 'file-cell' },
            h('span', { class: 'badge ' + badgeCls, style: 'margin-right:6px' }, kindTag),
            h('b', { style: 'font-family:var(--mono);font-size:12px' }, ent.path),
            ent.encrypted ? h('span', { class: 'badge', style: 'margin-left:6px;color:var(--red);border-color:var(--red)' }, 'ENCRYPTED') : null,
            ent.compressed ? h('span', { class: 'badge', style: 'margin-left:6px' }, 'ZLIB') : null
          ),
          h('td', { class: 'num' }, fmtSize(ent.size)),
          h('td', { class: 'file-act' }, dlBtn)
        ));
      }

      const pager = h('div', { class: 'row', style: 'justify-content:space-between;margin:6px 0' },
        h('span', { class: 'dim', style: 'font-family:var(--mono)' }, `SHOWING ${filtered.length ? start + 1 : 0}–${Math.min(filtered.length, start + slice.length)} OF ${filtered.length}`),
        totalPages > 1 ? h('div', { class: 'row', style: 'margin:0' },
          h('button', { class: 'sm', disabled: E.page <= 1, onclick: () => { E.page--; paintTable(); } }, 'Prev'),
          h('span', { class: 'dim', style: 'font-family:var(--mono)' }, `${E.page}/${totalPages}`),
          h('button', { class: 'sm', disabled: E.page >= totalPages, onclick: () => { E.page++; paintTable(); } }, 'Next')
        ) : null
      );

      listHolder.replaceChildren(
        pager,
        h('table', { class: 'ext-table' },
          h('thead', {}, h('tr', {},
            h('th', { style: 'width:28px' }, pageChk),
            h('th', {}, 'Entry Path'),
            h('th', {}, 'Size'),
            h('th', { style: 'text-align:right' }, 'Action')
          )),
          tbody
        )
      );
    };

    let qt;
    qInp.addEventListener('input', () => {
      clearTimeout(qt);
      qt = setTimeout(() => { E.q = qInp.value; E.page = 1; paintTable(); }, 100);
    });

    paintChips();
    paintTable();

    v.append(h('div', { class: 'panel-card' },
      h('div', { class: 'panel-head' },
        h('div', { class: 'ext-meta' },
          h('b', { style: 'color:var(--amber)' }, info.name),
          h('span', { class: 'badge k-dialog' }, info.version.toUpperCase()),
          h('span', {}, fmtSize(info.size)),
          selInfo,
          info.meta && info.meta.encryptedCount ? h('span', { class: 'err' }, `${info.meta.encryptedCount} encrypted (unsupported)`) : null
        ),
        closeArcBtn
      ),
      h('div', { class: 'row' }, extractZipBtn, importScriptsBtn, scnLangSel, astLangSel),
      h('div', { class: 'row' }, qInp),
      chipBar,
      listHolder
    ));
  }

  // ── Section 2: Patch / Archive Builder (.pfs / .xp3) ───────────────────
  const fmtSel = h('select', {
    class: 'archive-sel',
    onchange: () => { E.patchFmt = fmtSel.value; }
  },
    h('option', { value: 'pfs8', selected: E.patchFmt === 'pfs8' }, 'Artemis .pfs (pf8 · SHA-1 XOR — root.pfs.001)'),
    h('option', { value: 'pfs6', selected: E.patchFmt === 'pfs6' }, 'Artemis .pfs (pf6 · Plain)'),
    h('option', { value: 'xp3', selected: E.patchFmt === 'xp3' }, 'Kirikiri .xp3 (Zlib Unencrypted — patch.xp3)')
  );

  const packWithFormat = async (entries, defaultBase) => {
    if (E.patchFmt === 'pfs6') {
      const bytes = await packArchive('pfs', entries, { version: '6' });
      download(`${defaultBase || 'root'}.pfs.001`, bytes);
      return `${defaultBase || 'root'}.pfs.001`;
    }
    if (E.patchFmt === 'xp3') {
      const bytes = await packArchive('xp3', entries, { compress: true, compressIndex: true });
      download(`${defaultBase || 'patch'}.xp3`, bytes);
      return `${defaultBase || 'patch'}.xp3`;
    }
    const bytes = await packArchive('pfs', entries, { version: '8' });
    download(`${defaultBase || 'root'}.pfs.001`, bytes);
    return `${defaultBase || 'root'}.pfs.001`;
  };

  const patchOnlyTrChk = h('input', {
    type: 'checkbox',
    checked: E.patchOnlyTranslated,
    onchange: () => { E.patchOnlyTranslated = patchOnlyTrChk.checked; }
  });

  const buildFromProjBtn = ctx.proj ? h('button', { class: 'pri' }, 'Build Patch from Project') : null;
  if (buildFromProjBtn) {
    buildFromProjBtn.onclick = () => withBusy(buildFromProjBtn, 'Building Patch...', async () => {
      const allFiles = await P.listFiles(ctx.store, ctx.proj.id);
      const targets = E.patchOnlyTranslated
        ? allFiles.filter(f => f.stats && (f.stats.total - f.stats.todo) > 0)
        : allFiles;
      if (!targets.length) return toast('No project files match (translate at least 1 line or uncheck "Translated only")');
      const pb = createProgressBox(progHolder, `Repacking 0/${targets.length} scripts...`);
      try {
        const packedEntries = [];
        for (let i = 0; i < targets.length; i++) {
          const f = targets[i];
          pb.update(((i + 1) / targets.length) * 100, `Repacking ${i + 1}/${targets.length} · ${f.path || f.name}`);
          if (i % 5 === 0) await new Promise(r => setTimeout(r, 0));
          const r = await P.repackFile(ctx.store, f.id, repackOpts());
          packedEntries.push({ path: r.path || r.name, bytes: r.bytes });
        }
        pb.setIndeterminate('Packing archive...');
        const baseName = E.patchFmt === 'xp3' ? 'patch' : 'root';
        const outName = await packWithFormat(packedEntries, baseName);
        pb.clear();
        toast(`Built ${outName} (${packedEntries.length} files)`);
      } catch (err) {
        pb.clear();
        toastError('Build patch failed: ' + err.message);
        console.error(err);
      }
    });
  }

  const folderPackInp = h('input', {
    type: 'file',
    webkitdirectory: true,
    multiple: true,
    hidden: true,
    onchange: async () => {
      const fl = [...(folderPackInp.files || [])];
      folderPackInp.value = '';
      if (!fl.length) return;
      const pb = createProgressBox(progHolder, `Reading ${fl.length} files...`);
      try {
        const entries = [];
        for (let i = 0; i < fl.length; i++) {
          const f = fl[i];
          const rel = P.normPath(f.webkitRelativePath || f.name);
          const slash = rel.indexOf('/');
          const clean = slash >= 0 ? rel.slice(slash + 1) : rel;
          if (!clean || clean.startsWith('.')) continue;
          pb.update(((i + 1) / fl.length) * 100, `Reading ${i + 1}/${fl.length} · ${clean}`);
          entries.push({ path: clean, bytes: new Uint8Array(await f.arrayBuffer()) });
        }
        pb.setIndeterminate(`Packing ${entries.length} files...`);
        const baseName = E.patchFmt === 'xp3' ? 'patch' : 'root';
        const outName = await packWithFormat(entries, baseName);
        pb.clear();
        toast(`Packed ${outName} (${entries.length} files)`);
      } catch (err) {
        pb.clear();
        toastError('Pack folder failed: ' + err.message);
        console.error(err);
      }
    }
  });

  v.append(h('div', { class: 'panel-card' },
    h('div', { class: 'panel-head' },
      h('b', {}, 'PATCH & ARCHIVE BUILDER (.PFS / .XP3)'),
      h('span', { class: 'dim', style: 'font-family:var(--mono)' }, 'UNENCRYPTED / PF8 XOR')
    ),
    h('div', { class: 'row' },
      fmtSel,
      buildFromProjBtn,
      h('button', { onclick: () => folderPackInp.click() }, 'Pack Folder to Archive...'),
      ctx.proj ? h('label', { class: 'pill-chk' }, patchOnlyTrChk, 'Translated files only') : null,
      folderPackInp
    ),
    h('div', { class: 'dim' }, 'Artemis games load root.pfs.001 as an override patch on top of root.pfs; Kirikiri games load patch.xp3 automatically in the game folder.')
  ));
}
