// core/archives/pfs.js – Artemis Engine .pfs / .pfs.000 archive reader & packer (pf6 & pf8).
// Supports random-access inspection and extraction on multi-GB archives, plus patch/full PFS packing.
import { createArchiveSource, concatBytes, sha1 } from '../io/source.js';

const utf8Strict = new TextDecoder('utf-8', { fatal: true });
const utf8Loose = new TextDecoder('utf-8');
let sjisDecoder = null;
function decodeEntryName(bytes) {
  try { return utf8Strict.decode(bytes); } catch (e) { /* try Shift-JIS */ }
  try {
    if (!sjisDecoder) sjisDecoder = new TextDecoder('shift-jis');
    return sjisDecoder.decode(bytes);
  } catch (e) {
    return utf8Loose.decode(bytes);
  }
}

function normArchivePath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/').trim();
}

function toWinPath(p) {
  return normArchivePath(p).replace(/\//g, '\\');
}

function applyXorKey(data, key) {
  if (!key || !key.length) return data;
  const out = new Uint8Array(data.length);
  const klen = key.length;
  for (let i = 0; i < data.length; i++) {
    out[i] = data[i] ^ key[i % klen];
  }
  return out;
}

export async function detectPfs(rawSource) {
  const source = createArchiveSource(rawSource);
  if (source.size < 11) return false;
  const hdr = await source.read(0, 7);
  if (hdr.length < 7) return false;
  if (hdr[0] !== 0x70 || hdr[1] !== 0x66) return false; // 'pf'
  const ver = hdr[2];
  return ver === 0x36 || ver === 0x38 || ver === 0x32 || ver === 0x39; // '6', '8', '2', '9'
}

export async function inspectPfs(rawSource, name) {
  const source = createArchiveSource(rawSource, name);
  if (source.size < 11) throw new Error('Invalid PFS archive: file too small');
  const hdr = await source.read(0, 7);
  if (hdr[0] !== 0x70 || hdr[1] !== 0x66) throw new Error('Invalid PFS magic (expected "pf")');
  const verChar = String.fromCharCode(hdr[2]);
  if (verChar !== '6' && verChar !== '8' && verChar !== '2' && verChar !== '9') {
    throw new Error(`Unsupported PFS version: pf${verChar}`);
  }
  const hdv = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
  const indexSize = hdv.getUint32(3, true);
  if (indexSize < 4 || 7 + indexSize > source.size) {
    throw new Error(`Invalid PFS index size (${indexSize})`);
  }

  const indexBytes = await source.read(7, indexSize);
  const idv = new DataView(indexBytes.buffer, indexBytes.byteOffset, indexBytes.byteLength);
  const fileCount = idv.getUint32(0, true);
  const hasReservedField = verChar !== '2';
  const xorKey = (verChar === '8' || verChar === '9') ? sha1(indexBytes) : null;

  const entries = [];
  let pos = 4;
  for (let i = 0; i < fileCount; i++) {
    if (pos + 4 > indexBytes.length) throw new Error(`Corrupt PFS index at entry ${i}`);
    const nameLen = idv.getUint32(pos, true);
    pos += 4;
    const extraBytes = hasReservedField ? 12 : 8;
    if (pos + nameLen + extraBytes > indexBytes.length) {
      throw new Error(`Corrupt PFS entry ${i} (truncated name/meta)`);
    }
    const rawName = decodeEntryName(indexBytes.subarray(pos, pos + nameLen));
    pos += nameLen;
    if (hasReservedField) pos += 4; // reserved uint32 (usually 0)
    const offset = idv.getUint32(pos, true);
    const size = idv.getUint32(pos + 4, true);
    pos += 8;
    entries.push({
      index: i,
      path: normArchivePath(rawName),
      rawPath: rawName,
      offset,
      size,
      packedSize: size,
      compressed: false,
      encrypted: !!xorKey
    });
  }

  return {
    kind: 'pfs',
    version: 'pf' + verChar,
    name: source.name,
    size: source.size,
    meta: { version: 'pf' + verChar, xorEncrypted: !!xorKey },
    _xorKey: xorKey,
    entries
  };
}

export async function extractPfsEntry(rawSource, archiveInfo, entry) {
  const source = createArchiveSource(rawSource);
  if (!entry) throw new Error('Missing PFS entry');
  if (entry.size === 0) return new Uint8Array(0);
  if (entry.offset + entry.size > source.size) {
    throw new Error(`PFS entry "${entry.path}" exceeds archive bounds`);
  }
  const raw = await source.read(entry.offset, entry.size);
  if (archiveInfo && archiveInfo._xorKey) {
    return applyXorKey(raw, archiveInfo._xorKey);
  }
  return new Uint8Array(raw);
}

// Build a standard Artemis .pfs archive (pf8 with SHA-1 XOR key by default, or pf6 plain).
// Each entry: { path: string, bytes: Uint8Array }
export async function packPfs(entries, { version = '8' } = {}) {
  const verChar = String(version || '8').replace(/^pf/i, '');
  if (verChar !== '6' && verChar !== '8') {
    throw new Error(`Unsupported PFS pack version: ${version} (use "6" or "8")`);
  }
  const enc = new TextEncoder();
  const list = (entries || []).map(e => {
    const winPath = toWinPath(e.path || e.name || 'file.bin');
    const nameBytes = enc.encode(winPath);
    const data = e.bytes instanceof Uint8Array ? e.bytes : new Uint8Array(e.bytes || 0);
    return { winPath, nameBytes, data };
  });

  // 1. Compute entry table size + Artemis footer offset table size
  const entryRelOffsets = new Array(list.length);
  let entriesSectionLen = 4; // uint32 fileCount
  for (let i = 0; i < list.length; i++) {
    entryRelOffsets[i] = entriesSectionLen;
    entriesSectionLen += 4 + list[i].nameBytes.length + 12; // nameLen + name + reserved(4) + offset(4) + size(4)
  }
  // Artemis footer inside index: (fileCount + 1) * 8 bytes + 4 bytes (offset of table start relative to index)
  const footerStartRel = entriesSectionLen;
  const footerLen = (list.length + 1) * 8 + 4;
  const indexSize = entriesSectionLen + footerLen;
  const dataStartOffset = 7 + indexSize;

  // 2. Build index buffer with final absolute file offsets
  const indexBuf = new Uint8Array(indexSize);
  const idv = new DataView(indexBuf.buffer);
  idv.setUint32(0, list.length, true);
  let pos = 4;
  let curDataOffset = dataStartOffset;
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    idv.setUint32(pos, it.nameBytes.length, true); pos += 4;
    indexBuf.set(it.nameBytes, pos); pos += it.nameBytes.length;
    idv.setUint32(pos, 0, true); pos += 4; // reserved
    idv.setUint32(pos, curDataOffset, true); pos += 4;
    idv.setUint32(pos, it.data.length, true); pos += 4;
    curDataOffset += it.data.length;
  }

  // Write Artemis lookup offset table footer (compatible with GARbro & Artemis runtime)
  for (let i = 0; i < list.length; i++) {
    idv.setUint32(pos, entryRelOffsets[i] - 4, true); pos += 4;
    idv.setUint32(pos, 0, true); pos += 4;
  }
  idv.setUint32(pos, 0, true); pos += 4;
  idv.setUint32(pos, 0, true); pos += 4;
  idv.setUint32(pos, footerStartRel, true);

  // 3. Header (7 bytes)
  const hdr = new Uint8Array(7);
  hdr[0] = 0x70; hdr[1] = 0x66; hdr[2] = verChar.charCodeAt(0);
  new DataView(hdr.buffer).setUint32(3, indexSize, true);

  // 4. Payload chunks (XOR with SHA-1(indexBuf) for pf8)
  const xorKey = verChar === '8' ? sha1(indexBuf) : null;
  const parts = [hdr, indexBuf];
  for (let i = 0; i < list.length; i++) {
    parts.push(xorKey ? applyXorKey(list[i].data, xorKey) : list[i].data);
  }
  return concatBytes(parts);
}

export const pfsHandler = {
  kind: 'pfs',
  label: 'Artemis Engine (.pfs)',
  exts: ['.pfs', '.pfs.000', '.pfs.001'],
  detect: detectPfs,
  inspect: inspectPfs,
  extract: extractPfsEntry,
  pack: packPfs
};
