// ui/state.js – Shared reactive UI state, project lifecycle, theme/background config, scope helpers, and tab router.
import * as P from '../core/project.js';
import { $, h, lsGet, lsSet } from './dom.js';

export const PAGE = 50;

export const STAT_LABEL = { todo: 'Untranslated', draft: 'Draft', done: 'Done', flag: 'Flagged' };

export const QC_TYPE_LABEL = {
  tag: 'Tag Mismatch',
  tag_malformed: 'Malformed Tag',
  br: 'Line Break (<BR>)',
  jepang: 'Untranslated JP',
  gls: 'Glossary Mismatch'
};

export const TABS = [
  ['extract', '00 UNPACKER'],
  ['edit', '01 BACKLOG'],
  ['batch', '02 BATCH'],
  ['qc', '03 QC'],
  ['kamus', '04 GLOSSARY'],
  ['files', '05 ARCHIVE'],
  ['set', '06 CONFIG']
];

export const ctx = {
  store: null,
  proj: null,
  installEvt: null,
  qcAbort: null,
  swReg: null,
  updatePreviewFn: null,
  onEntryMutatedFn: null,
  ext: null
};

export const S = {
  tab: 'edit', scope: '', fid: '', folder: '', status: '', q: '', onlyChoices: false, page: 1,
  hideTagsInEdit: false,
  batchFrom: null, batchStatus: 'todo',
  qcPage: 1, qcFilter: 'all', qcTargetMode: 'polish', qcFrom: 1,
  qcRev: 1, qcCache: null,
  fileFilter: '', vntpFilter: false, scnLang: 0, astLang: 'ja', onlyTranslatedZip: false,
  writeSubfolder: true, showFormatsPop: false,
  frFind: '', frReplace: '', frTarget: 'all', frPreserve: true, frCase: false, frExact: false, frRegex: false, frTransOnly: false,
  showVnPreview: lsGet('vien.preview') === '1',
  theme: lsGet('vien.theme') || 'obsidian',
  uiMode: lsGet('vien.uiMode') || 'workstation',
  collapsedDirs: new Set(), _dirsInit: false, lastSummary: null
};

export function isEntryDialogue(entry) {
  if (!entry) return false;
  if (entry.name && !P.isNarrationSpeaker(entry.name)) return true;
  return entry.kind === 'dialog' || entry.kind === 'D';
}

export function applyUiMode(mode) {
  S.uiMode = mode === 'vn-classic' ? 'vn-classic' : 'workstation';
  lsSet('vien.uiMode', S.uiMode);
  document.documentElement.setAttribute('data-ui', S.uiMode);
  const link = $('#app-stylesheet');
  if (link) {
    const targetHref = S.uiMode === 'vn-classic' ? 'themes/vn-classic.css' : 'ui/styles.css';
    if (link.getAttribute('href') !== targetHref) link.setAttribute('href', targetHref);
  }
}

export function applyTheme(t) {
  S.theme = t || 'obsidian';
  lsSet('vien.theme', S.theme);
  document.documentElement.setAttribute('data-theme', S.theme);
}

export function applyBgConfig() {
  const mode = lsGet('vien.bgMode') || 'default';
  const custom = lsGet('vien.bgCustom') || '';
  const dim = lsGet('vien.bgDim') || '0.72';
  const blur = lsGet('vien.bgBlur') || '0px';
  const stageH = lsGet('vien.stageH') || '280px';
  const bgPos = lsGet('vien.bgPos') || '22%';
  const rootStyle = document.documentElement.style;
  if (mode === 'none') rootStyle.setProperty('--bg-img', 'none');
  else if (mode === 'custom' && custom) rootStyle.setProperty('--bg-img', `url("${custom}")`);
  else rootStyle.setProperty('--bg-img', "url('icons/vn-bg.svg')");
  rootStyle.setProperty('--bg-dim', dim);
  rootStyle.setProperty('--bg-blur', blur);
  rootStyle.setProperty('--stage-h', stageH);
  rootStyle.setProperty('--bg-pos', bgPos);
}

export function markQcDirty() {
  S.qcRev++;
  S.qcCache = null;
}

export function applyScope(val) {
  S.scope = val || '';
  if (!val) { S.fid = ''; S.folder = ''; }
  else if (val.startsWith('dir:')) { S.fid = ''; S.folder = val.slice(4); }
  else if (val.startsWith('fid:')) { S.fid = val.slice(4); S.folder = ''; }
  else { S.fid = val; S.folder = ''; }
}

export function sanitizeScope(files) {
  if (!S.fid && !S.folder) return false;
  const list = files || [];
  if (S.fid && !list.some(f => f.id === S.fid)) {
    applyScope('');
    S.batchFrom = null;
    S.page = 1;
    return true;
  }
  if (S.folder) {
    const matched = P.resolveScopeFids(list, { folder: S.folder });
    if (!matched || !matched.length) {
      applyScope('');
      S.batchFrom = null;
      S.page = 1;
      return true;
    }
  }
  return false;
}

export function computeScopeStats(files, rfids) {
  if (!rfids) return (ctx.proj && ctx.proj.stats) || { total: 0, todo: 0, draft: 0, done: 0, flag: 0 };
  const set = new Set(rfids);
  const acc = { total: 0, todo: 0, draft: 0, done: 0, flag: 0 };
  for (const f of files || []) {
    if (!set.has(f.id)) continue;
    const fs = f.stats || { total: f.entryCount || 0, todo: f.entryCount || 0, draft: 0, done: 0, flag: 0 };
    acc.total += fs.total || 0;
    acc.todo += fs.todo || 0;
    acc.draft += fs.draft || 0;
    acc.done += fs.done || 0;
    acc.flag += fs.flag || 0;
  }
  return acc;
}

export function paintHeaderSync(s) {
  if (!ctx.proj || !s) {
    $('#crumb').textContent = '';
    $('#prog').textContent = '';
    $('#bar').firstChild.style.width = '0';
    return;
  }
  const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
  $('#crumb').textContent = '[ SCENE : ' + ctx.proj.name + ' ]';
  $('#crumb').title = 'Return to Project Select (Save / Load Slots)';
  $('#prog').textContent = `${s.done}/${s.total} · ${pct}%`;
  $('#bar').firstChild.style.width = pct + '%';
}

export async function refreshHeader() {
  if (!ctx.proj) { paintHeaderSync(null); return; }
  if (ctx.proj.stats && typeof ctx.proj.stats.total === 'number') paintHeaderSync(ctx.proj.stats);
  const s = await P.stats(ctx.store, ctx.proj.id);
  if (ctx.proj) { ctx.proj.stats = s; paintHeaderSync(s); }
}

const routes = {};
export function registerRoutes(map) {
  Object.assign(routes, map);
}

export function mountNav() {
  const nav = $('#nav');
  nav.hidden = !ctx.proj;
  document.body.classList.toggle('has-nav', !!ctx.proj);
  nav.replaceChildren();
  if (!ctx.proj) return;
  for (const [id, label] of TABS) {
    nav.append(h('button', {
      class: S.tab === id ? 'on' : '',
      onclick: () => {
        if (ctx.qcAbort) { ctx.qcAbort.abort(); ctx.qcAbort = null; }
        S.tab = id;
        render();
      }
    }, label));
  }
}

export async function render() {
  ctx.updatePreviewFn = null;
  ctx.onEntryMutatedFn = null;
  mountNav();
  if (ctx.proj && ctx.proj.stats) paintHeaderSync(ctx.proj.stats);
  else await refreshHeader();
  const v = $('#view');
  v.replaceChildren();
  if (!ctx.proj) {
    if (S.tab === 'extract' && routes.extract) return routes.extract(v);
    return routes.home(v);
  }
  if (S.tab === 'extract') return routes.extract(v);
  if (S.tab === 'edit') return routes.edit(v);
  if (S.tab === 'batch') return routes.batch(v);
  if (S.tab === 'qc') return routes.qc(v);
  if (S.tab === 'kamus') return routes.kamus(v);
  if (S.tab === 'files') return routes.files(v);
  return routes.set(v);
}

export async function openProject(id) {
  if (ctx.qcAbort) { ctx.qcAbort.abort(); ctx.qcAbort = null; }
  ctx.updatePreviewFn = null;
  ctx.onEntryMutatedFn = null;
  ctx.proj = id ? await P.ensureMigrated(ctx.store, id) : null;
  if (id && !ctx.proj) return render();
  lsSet('vien.pid', id || '');
  applyScope('');
  S.status = '';
  S.q = '';
  S.onlyChoices = false;
  S.page = 1;
  S.qcPage = 1;
  S.qcFilter = 'all';
  S.qcTargetMode = 'polish';
  S.qcFrom = 1;
  S.tab = 'edit';
  S.batchFrom = null;
  S.batchStatus = 'todo';
  S.qcCache = null;
  S.fileFilter = '';
  S.lastSummary = null;
  S.collapsedDirs = new Set();
  S._dirsInit = false;
  if (ctx.proj && ctx.proj.stats && !ctx.proj.stats.total) S.tab = 'files';
  await render();
}

export function buildScopePicker(files, onChange) {
  const dirs = new Map();
  for (const f of files) {
    const fs = f.stats || { total: f.entryCount || 0, todo: f.entryCount || 0 };
    const tr = Math.max(0, (fs.total || 0) - (fs.todo || 0));
    const d = P.dirName(f.path || f.name);
    if (d) {
      const parts = d.split('/');
      for (let i = 1; i <= parts.length; i++) {
        const sub = parts.slice(0, i).join('/');
        const cur = dirs.get(sub) || { count: 0, tr: 0, total: 0 };
        cur.count++;
        cur.tr += tr;
        cur.total += fs.total || 0;
        dirs.set(sub, cur);
      }
    }
  }
  const sortedDirs = [...dirs.keys()].sort(P.naturalPathCompare);
  const sel = h('select', { class: 'scope-sel', onchange: e => { applyScope(e.target.value); S.batchFrom = null; onChange(); } });
  const populate = (filterStr = '') => {
    const flt = filterStr.trim().toLowerCase();
    const pStats = (ctx.proj && ctx.proj.stats) || { total: 0, todo: 0 };
    const pTr = Math.max(0, (pStats.total || 0) - (pStats.todo || 0));
    const pPct = pStats.total ? Math.round((pTr / pStats.total) * 100) : 0;
    sel.replaceChildren(h('option', { value: '' }, `All Files (${pPct}% · ${pTr}/${pStats.total || 0})`));
    for (const d of sortedDirs) {
      if (flt && !d.toLowerCase().includes(flt)) continue;
      const val = 'dir:' + d;
      const info = dirs.get(d);
      const dPct = info.total ? Math.round((info.tr / info.total) * 100) : 0;
      sel.append(h('option', { value: val, selected: S.scope === val }, `[${String(dPct).padStart(3, ' ')}%] [Dir] ${d}/ (${info.tr}/${info.total} · ${info.count} files)`));
    }
    for (const f of files) {
      const label = f.path || f.name;
      if (flt && !label.toLowerCase().includes(flt)) continue;
      const fs = f.stats || { total: f.entryCount || 0, todo: f.entryCount || 0 };
      const tr = Math.max(0, (fs.total || 0) - (fs.todo || 0));
      const pct = fs.total ? Math.round((tr / fs.total) * 100) : 0;
      sel.append(h('option', { value: f.id, selected: S.fid === f.id || S.scope === f.id }, `[${String(pct).padStart(3, ' ')}%] ${label} (${tr}/${fs.total || 0})`));
    }
  };
  populate('');
  if (files.length <= 8 && !sortedDirs.length) return [sel];
  const filterInp = h('input', { class: 'scope-filter', placeholder: 'Filter files...', oninput: () => populate(filterInp.value) });
  return [sel, filterInp];
}
