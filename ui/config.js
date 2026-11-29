// ui/config.js – 06 CONFIG (VN System Config Screen, Themes, Wallpaper, Backup & Maintenance).
import * as P from '../core/project.js';
import { exportProject } from '../core/backup.js';
import { h, lsGet, lsSet, toast, toastError, download, withBusy, createProgressBox } from './dom.js';
import { ctx, S, applyUiMode, applyTheme, applyBgConfig, refreshHeader, openProject } from './state.js';
import { confirmModal } from './modal.js';

async function storageInfo(p) {
  const parts = [];
  parts.push(p.settings.lastBackup ? 'Last backup: ' + new Date(p.settings.lastBackup).toLocaleString() : 'Never backed up');
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const e = await navigator.storage.estimate();
      parts.push(`Storage: ${(e.usage / 1048576).toFixed(1)} MB used`);
    }
    if (navigator.storage && navigator.storage.persisted) {
      parts.push((await navigator.storage.persisted()) ? 'Persistent storage: yes' : 'Persistent storage: no');
    }
  } catch (e) { /* ignore */ }
  return parts.join(' · ');
}

export async function renderSettings(v) {
  const s = ctx.proj.settings;
  const name = h('input', { class: 'cfg-inp', value: ctx.proj.name });
  const wrap = h('input', { type: 'number', min: 0, value: s.wrapWidth || 0, style: 'width:110px' });
  const bs = h('input', { type: 'number', min: 1, value: s.batchSize || 100, style: 'width:110px' });
  let curWrapSep = s.wrapSep || (s.rt2AsSpace ? 'rt2' : 'auto');
  let curQm = s.quoteMode || 'keep';

  const wrapCustom = h('input', {
    class: 'cfg-inp',
    placeholder: 'Custom separator (e.g. [n], <br>, %r;)',
    value: s.wrapSepCustom || '',
    style: (curWrapSep === 'custom' ? 'display:inline-block' : 'display:none')
  });

  const save = async (silent = false) => {
    ctx.proj.name = name.value.trim() || ctx.proj.name;
    Object.assign(ctx.proj.settings, {
      wrapWidth: +wrap.value || 0,
      wrapSep: curWrapSep,
      wrapSepCustom: wrapCustom.value,
      rt2AsSpace: curWrapSep === 'rt2',
      batchSize: Math.max(1, +bs.value || 100),
      textOut: 'keep',
      quoteMode: curQm,
      maxLen: 0
    });
    await ctx.store.put('projects', ctx.proj);
    await refreshHeader();
    if (!silent) toast('System config saved');
  };

  name.onchange = () => save();
  wrap.onchange = () => save();
  bs.onchange = () => save();
  wrapCustom.onchange = () => save();

  const uiModeGroup = h('div', { class: 'opt-group' });
  const paintUiModes = () => {
    uiModeGroup.replaceChildren(
      ...[
        ['workstation', 'Workstation (Efficiency)'],
        ['vn-classic', 'VN Classic (Backup Theme)']
      ].map(([k, lbl]) =>
        h('button', {
          class: 'chip' + (S.uiMode === k ? ' on' : ''),
          onclick: () => { applyUiMode(k); paintUiModes(); toast(`UI Layout: ${lbl}`); }
        }, lbl)
      )
    );
  };
  paintUiModes();

  const themeGroup = h('div', { class: 'opt-group' });
  const paintThemes = () => {
    themeGroup.replaceChildren(
      ...[['obsidian', 'Obsidian Gold'], ['navy', 'VN Navy Glass'], ['crimson', 'Crimson Night']].map(([k, lbl]) =>
        h('button', {
          class: 'chip' + (S.theme === k ? ' on' : ''),
          onclick: () => { applyTheme(k); paintThemes(); toast(`Theme: ${lbl}`); }
        }, lbl)
      )
    );
  };
  paintThemes();

  const sepGroup = h('div', { class: 'opt-group' });
  const paintSeps = () => {
    sepGroup.replaceChildren(
      ...[
        ['auto', 'Auto (Engine Default)'],
        ['lf', '\\n (LF)'],
        ['crlf', '\\r\\n (CRLF)'],
        ['[r]', '[r] (Kirikiri)'],
        ['rt2', '{"rt2"} (Artemis .ast)'],
        ['custom', 'Custom']
      ].map(([k, lbl]) =>
        h('button', {
          class: 'chip' + (curWrapSep === k ? ' on' : ''),
          onclick: () => {
            curWrapSep = k;
            wrapCustom.style.display = k === 'custom' ? 'inline-block' : 'none';
            paintSeps();
            save();
          }
        }, lbl)
      )
    );
  };
  paintSeps();

  const qmGroup = h('div', { class: 'opt-group' });
  const paintQm = () => {
    qmGroup.replaceChildren(
      ...[
        ['keep', 'Keep 「 」 『 』'],
        ['ascii', 'ASCII " " / \' \''],
        ['curly', 'Curly “ ” / ‘ ’']
      ].map(([k, lbl]) =>
        h('button', {
          class: 'chip' + (curQm === k ? ' on' : ''),
          onclick: () => { curQm = k; paintQm(); save(); }
        }, lbl)
      )
    );
  };
  paintQm();

  const stor = h('div', { class: 'dim', style: 'font-family:var(--mono);margin-top:8px' }, '...');
  storageInfo(ctx.proj).then(t => { stor.textContent = t; });

  v.append(
    h('div', { class: 'panel-card' },
      h('div', { class: 'panel-head' }, h('b', {}, 'SYSTEM // ENVIRONMENT & REPACK CONFIG')),
      h('div', { class: 'cfg-row' },
        h('div', {}, h('div', { class: 'cfg-lbl' }, 'UI Layout Mode'), h('div', { class: 'cfg-sub' }, 'Switch between fast flat Workstation UI and preserved VN Classic theme')),
        uiModeGroup
      ),
      h('div', { class: 'cfg-row' },
        h('div', {}, h('div', { class: 'cfg-lbl' }, 'Interface Theme'), h('div', { class: 'cfg-sub' }, 'Color accent scheme')),
        themeGroup
      ),
      (() => {
        let bgMode = lsGet('vien.bgMode') || 'default';
        const bgGroup = h('div', { class: 'opt-group' });
        const bgInp = h('input', {
          type: 'file',
          accept: 'image/*',
          hidden: true,
          onchange: () => {
            const f = bgInp.files && bgInp.files[0];
            if (!f) return;
            const reader = new FileReader();
            reader.onload = () => {
              const dataUrl = String(reader.result || '');
              if (!lsSet('vien.bgCustom', dataUrl)) {
                toastError('Wallpaper image is too large for browser storage — please use a smaller image (< 3 MB)');
                return;
              }
              lsSet('vien.bgMode', 'custom');
              bgMode = 'custom';
              applyBgConfig();
              paintBg();
              toast('Full-screen wallpaper applied!');
            };
            reader.readAsDataURL(f);
          }
        });
        let stageH = lsGet('vien.stageH') || '280px';
        let bgPos = lsGet('vien.bgPos') || '22%';
        const dimSlider = h('input', {
          type: 'range', min: '0.20', max: '0.92', step: '0.03',
          value: lsGet('vien.bgDim') || '0.72',
          title: 'Wallpaper Dim / Darkness',
          style: 'width:105px;padding:0',
          oninput: () => { lsSet('vien.bgDim', dimSlider.value); applyBgConfig(); }
        });
        const blurSlider = h('input', {
          type: 'range', min: '0', max: '14', step: '1',
          value: parseInt(lsGet('vien.bgBlur') || '0', 10),
          title: 'Wallpaper Blur',
          style: 'width:90px;padding:0',
          oninput: () => { lsSet('vien.bgBlur', blurSlider.value + 'px'); applyBgConfig(); }
        });
        const paintBg = () => {
          bgGroup.replaceChildren(
            h('button', { class: 'chip' + (bgMode === 'default' ? ' on' : ''), onclick: () => { bgMode = 'default'; lsSet('vien.bgMode', 'default'); applyBgConfig(); paintBg(); toast('Default anime wallpaper applied'); } }, 'Default Anime Scene'),
            h('button', { class: 'chip' + (bgMode === 'custom' ? ' on' : ''), onclick: () => bgInp.click() }, 'Upload Custom Wallpaper / CG...'),
            h('button', { class: 'chip' + (bgMode === 'none' ? ' on' : ''), onclick: () => { bgMode = 'none'; lsSet('vien.bgMode', 'none'); applyBgConfig(); paintBg(); toast('Wallpaper disabled'); } }, 'Solid Background (Off)'),
            bgInp
          );
        };
        paintBg();
        const hGroup = h('div', { class: 'opt-group' });
        const paintH = () => {
          hGroup.replaceChildren(
            ...[['190px', 'Compact (190px)'], ['280px', 'Normal (280px)'], ['380px', 'Theater (380px)']].map(([val, lbl]) =>
              h('button', { class: 'chip' + (stageH === val ? ' on' : ''), onclick: () => { stageH = val; lsSet('vien.stageH', val); applyBgConfig(); paintH(); } }, lbl)
            )
          );
        };
        paintH();
        const posGroup = h('div', { class: 'opt-group' });
        const paintPos = () => {
          posGroup.replaceChildren(
            ...[['12%', 'Top Focus'], ['28%', 'Center Focus'], ['55%', 'Bottom Focus']].map(([val, lbl]) =>
              h('button', { class: 'chip' + (bgPos === val ? ' on' : ''), onclick: () => { bgPos = val; lsSet('vien.bgPos', val); applyBgConfig(); paintPos(); } }, lbl)
            )
          );
        };
        paintPos();
        return [
          h('div', { class: 'cfg-row' },
            h('div', {}, h('div', { class: 'cfg-lbl' }, 'Full-Screen VN Wallpaper'), h('div', { class: 'cfg-sub' }, 'Artwork displayed across the entire app background')),
            bgGroup
          ),
          h('div', { class: 'cfg-row' },
            h('div', {}, h('div', { class: 'cfg-lbl' }, 'Wallpaper Dimming & Blur'), h('div', { class: 'cfg-sub' }, 'Adjust darkness (left) and softness/blur (right) so backlog text is always readable')),
            h('div', { class: 'row', style: 'margin:0;gap:12px' },
              h('div', { class: 'row', style: 'margin:0;gap:6px' }, h('span', { class: 'dim' }, 'Darkness:'), dimSlider),
              h('div', { class: 'row', style: 'margin:0;gap:6px' }, h('span', { class: 'dim' }, 'Blur:'), blurSlider)
            )
          ),
          h('div', { class: 'cfg-row' },
            h('div', {}, h('div', { class: 'cfg-lbl' }, 'Wallpaper Vertical Alignment'), h('div', { class: 'cfg-sub' }, 'Align image vertically so character face or scene focus stays centered')),
            posGroup
          ),
          h('div', { class: 'cfg-row' },
            h('div', {}, h('div', { class: 'cfg-lbl' }, 'VN Box Preview Stage Height'), h('div', { class: 'cfg-sub' }, 'Height of the simulation stage when [VN Box Preview] checkbox is enabled')),
            hGroup
          )
        ];
      })(),
      h('div', { class: 'cfg-row' },
        h('div', {}, h('div', { class: 'cfg-lbl' }, 'Project Title'), h('div', { class: 'cfg-sub' }, 'Displayed in scene header and exported archives')),
        name
      ),
      h('div', { class: 'cfg-row' },
        h('div', {}, h('div', { class: 'cfg-lbl' }, 'Default Batch Size'), h('div', { class: 'cfg-sub' }, 'Number of lines exported per batch in 02 BATCH and 03 QC')),
        bs
      ),
      h('div', { class: 'cfg-row' },
        h('div', {}, h('div', { class: 'cfg-lbl' }, 'Message Box Wrap Width'), h('div', { class: 'cfg-sub' }, 'Characters per line on repack & live preview (0 = disabled)')),
        wrap
      ),
      h('div', { class: 'cfg-row' },
        h('div', {}, h('div', { class: 'cfg-lbl' }, 'Multiline Break Mode'), h('div', { class: 'cfg-sub' }, 'Line break code inserted on automatic wrap (.ast uses standard repack unless {"rt2"} is selected)')),
        h('div', { class: 'row', style: 'margin:0' }, sepGroup, wrapCustom)
      ),
      h('div', { class: 'cfg-row' },
        h('div', {}, h('div', { class: 'cfg-lbl' }, 'Dialogue Quote Style'), h('div', { class: 'cfg-sub' }, 'Converted at repack time; stored translations remain untouched')),
        qmGroup
      ),
      h('div', { class: 'row', style: 'margin-top:12px;margin-bottom:0' },
        h('button', { class: 'pri', onclick: () => save(false) }, 'Save Settings')
      )
    ),
    h('div', { class: 'panel-card' },
      h('div', { class: 'panel-head' }, h('b', {}, 'SYSTEM // DATA BACKUP & MAINTENANCE')),
      h('p', { class: 'dim', style: 'margin-top:0' }, 'All project data is stored locally in this browser. Export backups regularly.'),
      (() => {
        const cfgProg = h('div');
        const backupBtn = h('button', {}, 'Backup Project (.vien.gz)');
        const updBtn = h('button', {}, 'Check for Updates');
        const reloadBtn = h('button', {
          title: 'Clear cached app shell files and reload directly from server (your projects and translations in IndexedDB are untouched)'
        }, 'Force Reload Cache');
        const delProjBtn = h('button', { class: 'danger chip-right' }, 'Delete Project');

        backupBtn.onclick = () => withBusy(backupBtn, 'Backing up...', async () => {
          try {
            const b = await exportProject(ctx.store, ctx.proj.id);
            download((ctx.proj.name.replace(/[^\w.-]+/g, '_') || 'vien_tool') + '_' + new Date().toISOString().slice(0, 10) + '.vien.gz', b, 'application/gzip');
            ctx.proj.settings.lastBackup = Date.now();
            await ctx.store.put('projects', ctx.proj);
            toast('Backup downloaded');
            stor.textContent = await storageInfo(ctx.proj);
          } catch (err) {
            toastError('Backup failed: ' + err.message);
            console.error(err);
          }
        }, { disableAll: [delProjBtn] });

        updBtn.onclick = () => withBusy(updBtn, 'Checking...', async () => {
          if (!ctx.swReg) return toast('Service Worker not active in this session');
          toast('Checking for updates...');
          try {
            await ctx.swReg.update();
            if (ctx.swReg.installing) {
              await new Promise(resolve => {
                const w = ctx.swReg.installing;
                if (!w) return resolve();
                w.addEventListener('statechange', () => {
                  if (w.state === 'installed' || w.state === 'activated' || w.state === 'redundant') resolve();
                });
                setTimeout(resolve, 4000);
              });
            }
            if (ctx.swReg.waiting) {
              toast('New version found — applying update...');
              ctx.swReg.waiting.postMessage('SKIP_WAITING');
              setTimeout(() => location.reload(), 400);
            } else {
              toast(`Already on the latest version (VIEN TOOL v${P.APP_VERSION || '2.0.0'})`);
            }
          } catch (e) { toastError('Update check failed: ' + e.message); }
        });

        reloadBtn.onclick = () => withBusy(reloadBtn, 'Reloading...', async () => {
          toast('Clearing app cache and reloading...');
          try {
            if (window.caches) {
              const ks = await caches.keys();
              await Promise.all(ks.map(k => caches.delete(k)));
            }
            if (ctx.swReg) {
              await ctx.swReg.unregister();
            }
          } catch (e) { /* ignore */ }
          location.reload();
        });

        delProjBtn.onclick = async () => {
          const totalLines = (ctx.proj && ctx.proj.stats && ctx.proj.stats.total) || 0;
          const ok = await confirmModal({
            title: 'DELETE PROJECT',
            message: `Delete project "${ctx.proj.name}" (${totalLines} lines) and all its files and translations?\n\nThis action cannot be undone.`,
            confirmLabel: 'Delete Project',
            danger: true
          });
          if (!ok) return;
          await withBusy(delProjBtn, 'Deleting...', async () => {
            const pb = createProgressBox(cfgProg, `Deleting "${ctx.proj.name}"...`);
            try {
              const pName = ctx.proj.name;
              await P.deleteProject(ctx.store, ctx.proj.id, {
                onProgress: ({ deleted, total }) => {
                  if (total > 0) pb.update((deleted / total) * 100, `Deleting "${pName}" (${deleted}/${total} lines)...`);
                }
              });
              pb.clear();
              toast(`Deleted "${pName}"`);
              await openProject(null);
            } catch (err) {
              pb.clear();
              toastError('Delete project failed: ' + err.message);
              console.error(err);
            }
          }, { disableAll: [backupBtn, updBtn, reloadBtn] });
        };

        return [
          h('div', { class: 'row' }, backupBtn, updBtn, reloadBtn, delProjBtn),
          cfgProg
        ];
      })(),
      stor
    )
  );
}
