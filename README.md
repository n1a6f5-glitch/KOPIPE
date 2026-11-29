# VIEN TOOL — Visual Novel Archive & Script Workbench

**VIEN TOOL** is a fast, offline-first Visual Novel modding and localization workbench built with pure ES Modules, Web Workers, and IndexedDB — designed for Web PWA, PC CLI, and Tauri desktop builds.

## Supported Script Engines & Formats
- **Kirikiri / KAG**: `.ks` and `.txt` scripts (Shift-JIS, UTF-8, UTF-16LE)
- **Kirikiri M2 / PSB**: `.scn` compiled binary scenes (plain PSB, dual-key XOR, MDF zlib containers, multi-language slots `0..3`) with diagnostic logs and self-verification on repack
- **Artemis Engine**: `.ast` Lua AST scripts (v1 & v2.0, multi-language `ja`/`en`/`id`, `select` choices, `phonechat` orphan names) and Artemis `.txt`
- **VNTextPatch**: `.json` (`[{ name, message }]`) arrays

## Architecture
- `core/` — 100% platform-agnostic headless core (script engines, project store, QC, batch, Web Worker bridge, and upcoming random-access archive engines `.pfs`/`.xp3`).
- `ui/` — Modular zero-bundler ES Module UI.
- `themes/vn-classic.css` — Preserved classic Visual Novel UI theme (Obsidian Gold / VN Navy / Crimson Night).

## Development & Verification
```bash
npm install
npm run lint
npm test
```
