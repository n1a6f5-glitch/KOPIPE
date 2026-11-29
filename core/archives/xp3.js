// core/archives/xp3.js – Kirikiri / KirikiriZ .xp3 archive reader & patch/full packer (unencrypted).
// Supports XP3 v1 & v2 minor headers, zlib-compressed & raw indices, multi-segment entries, and patch.xp3 creation.
import { createArchiveSource, concatBytes, adler32, zlibInflate, zlibDeflate } from '../io/source.js';

const XP3_MAGIC = new Uint8Array([0x58, 0x50, 0x33, 0x0D, 0x0A, 0x20, 0x0A, 0x1A, 0x8B, 0x67, 0x01]);
const utf16leDec = new TextDecoder('utf-16le');

function normArchivePath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/').trim();
}

function readTag4(u8, off) {
  return String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
}

function readU64LE(dv, off) {
  const lo = dv.getUint32(off, true);
  const hi = dv.getUint32(off + 4, true);
  return hi * 0x100000000 + lo;
}

function writeU64LE(dv, off, val) {
  const n = Number(val) || 0;
  const lo = n >>> 0;
  const hi = Math.floor(n / 0x100000000) >>> 0;
  dv.setUint32(off, lo, true);
  dv.setUint32(off + 4, hi, true);
}

function encodeUtf16LE(str) {
  const out = new Uint8Array(str.length * 2);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < str.length; i++) dv.setUint16(i * 2, str.charCodeAt(i), true);
  return out;
}

function matchesMagic(buf) {
  if (!buf || buf.length < XP3_MAGIC.length) return false;
  for (let i = 0; i < XP3_MAGIC.length; i++) {
    if (buf[i] !== XP3_MAGIC[i]) return false;
  }
  return true;
}

export async function detectXp3(rawSource) {
  const source = createArchiveSource(rawSource);
  if (source.size < 20) return false;
  const hdr = await source.read(0, 11);
  return matchesMagic(hdr);
}

function parseXp3Index(indexBytes) {
  const dv = new DataView(indexBytes.buffer, indexBytes.byteOffset, indexBytes.byteLength);
  const entries = [];
  let pos = 0;
  while (pos + 12 <= indexBytes.length) {
    const tag = readTag4(indexBytes, pos);
    const chunkSize = readU64LE(dv, pos + 4);
    const chunkStart = pos + 12;
    const chunkEnd = chunkStart + chunkSize;
    if (chunkEnd > indexBytes.length) break;

    if (tag === 'File') {
      let sp = chunkStart;
      let path = '';
      let flags = 0;
      let origSize = 0;
      let packedSize = 0;
      let adler = 0;
      const segments = [];

      while (sp + 12 <= chunkEnd) {
        const subTag = readTag4(indexBytes, sp);
        const subSize = readU64LE(dv, sp + 4);
        const subStart = sp + 12;
        const subEnd = subStart + subSize;
        if (subEnd > chunkEnd) break;

        if (subTag === 'info' && subSize >= 22) {
          flags = dv.getUint32(subStart, true);
          origSize = readU64LE(dv, subStart + 4);
          packedSize = readU64LE(dv, subStart + 12);
          const nameLen = dv.getUint16(subStart + 20, true);
          const nameByteLen = nameLen * 2;
          if (subStart + 22 + nameByteLen <= subEnd) {
            path = utf16leDec.decode(indexBytes.subarray(subStart + 22, subStart + 22 + nameByteLen));
          }
        } else if (subTag === 'segm') {
          let segPos = subStart;
          while (segPos + 28 <= subEnd) {
            const segFlags = dv.getUint32(segPos, true);
            const segOffset = readU64LE(dv, segPos + 4);
            const segOrigSize = readU64LE(dv, segPos + 12);
            const segPackedSize = readU64LE(dv, segPos + 20);
            segments.push({
              compressed: (segFlags & 1) !== 0,
              flags: segFlags,
              offset: segOffset,
              origSize: segOrigSize,
              packedSize: segPackedSize
            });
            segPos += 28;
          }
        } else if (subTag === 'adlr' && subSize >= 4) {
          adler = dv.getUint32(subStart, true);
        }

        sp = subEnd;
      }

      if (path) {
        const encrypted = (flags & 0x80000000) !== 0;
        const totalSegPacked = segments.reduce((a, s) => a + s.packedSize, 0);
        const firstOffset = segments.length ? segments[0].offset : 0;
        entries.push({
          index: entries.length,
          path: normArchivePath(path),
          rawPath: path,
          offset: firstOffset,
          size: origSize,
          packedSize: packedSize || totalSegPacked,
          compressed: segments.some(s => s.compressed),
          encrypted,
          adler,
          flags,
          segments
        });
      }
    }

    pos = chunkEnd;
  }
  return entries;
}

export async function inspectXp3(rawSource, name) {
  const source = createArchiveSource(rawSource, name);
  if (source.size < 20) throw new Error('Invalid XP3 archive: file too small');
  const hdr = await source.read(0, Math.min(40, source.size));
  if (!matchesMagic(hdr)) throw new Error('Invalid XP3 signature');

  const hdv = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
  let indexOffset = readU64LE(hdv, 11);
  let minorVersion = 0;

  // Detect KirikiriZ / XP3 v2 extended header
  if (indexOffset === 0x17 && hdr.length >= 40) {
    const mv = hdv.getUint32(19, true);
    if (mv === 1 && hdr[23] === 0x80) {
      minorVersion = 1;
      indexOffset = readU64LE(hdv, 32);
    }
  }

  if (indexOffset < 19 || indexOffset >= source.size) {
    throw new Error(`Invalid XP3 index offset (${indexOffset})`);
  }

  const idxHdr = await source.read(indexOffset, Math.min(17, source.size - indexOffset));
  if (idxHdr.length < 9) throw new Error('Truncated XP3 index header');
  const idv = new DataView(idxHdr.buffer, idxHdr.byteOffset, idxHdr.byteLength);
  const idxFlags = idxHdr[0];
  const idxCompressed = (idxFlags & 1) !== 0;

  let indexBytes;
  if (idxCompressed) {
    if (idxHdr.length < 17) throw new Error('Truncated compressed XP3 index header');
    const packedSize = readU64LE(idv, 1);
    if (indexOffset + 17 + packedSize > source.size) {
      throw new Error('XP3 compressed index exceeds archive bounds');
    }
    const packedBuf = await source.read(indexOffset + 17, packedSize);
    indexBytes = await zlibInflate(packedBuf);
  } else {
    const rawSize = readU64LE(idv, 1);
    if (indexOffset + 9 + rawSize > source.size) {
      throw new Error('XP3 raw index exceeds archive bounds');
    }
    indexBytes = await source.read(indexOffset + 9, rawSize);
  }

  const entries = parseXp3Index(indexBytes);
  const encryptedCount = entries.filter(e => e.encrypted).length;

  return {
    kind: 'xp3',
    version: minorVersion ? 'xp3-v2' : 'xp3-v1',
    name: source.name,
    size: source.size,
    meta: {
      version: minorVersion ? 'xp3-v2' : 'xp3-v1',
      indexCompressed: idxCompressed,
      encryptedCount
    },
    entries
  };
}

export async function extractXp3Entry(rawSource, _archiveInfo, entry) {
  const source = createArchiveSource(rawSource);
  if (!entry) throw new Error('Missing XP3 entry');
  if (entry.encrypted) {
    throw new Error(`XP3 entry "${entry.path}" is encrypted (protected flag set) — only unencrypted XP3 archives are supported`);
  }
  if (!entry.segments || !entry.segments.length || entry.size === 0) {
    return new Uint8Array(0);
  }
  const chunks = [];
  for (let i = 0; i < entry.segments.length; i++) {
    const seg = entry.segments[i];
    if (seg.offset + seg.packedSize > source.size) {
      throw new Error(`XP3 segment ${i} of "${entry.path}" exceeds archive bounds`);
    }
    const raw = await source.read(seg.offset, seg.packedSize);
    chunks.push(seg.compressed ? await zlibInflate(raw) : raw);
  }
  return chunks.length === 1 ? new Uint8Array(chunks[0]) : concatBytes(chunks);
}

function makeChunk(tag4, payload) {
  const out = new Uint8Array(12 + payload.length);
  for (let i = 0; i < 4; i++) out[i] = tag4.charCodeAt(i);
  const dv = new DataView(out.buffer);
  writeU64LE(dv, 4, payload.length);
  out.set(payload, 12);
  return out;
}

// Build a standard unencrypted Kirikiri .xp3 archive (ideal for patch.xp3 or full repack).
// Each entry: { path: string, bytes: Uint8Array }
export async function packXp3(entries, { compress = true, compressIndex = true } = {}) {
  const header = new Uint8Array(19);
  header.set(XP3_MAGIC, 0);

  const payloadParts = [header];
  const fileChunks = [];
  let curOffset = 19;

  for (let i = 0; i < (entries || []).length; i++) {
    const e = entries[i];
    const cleanPath = normArchivePath(e.path || e.name || `file_${i}.bin`);
    const orig = e.bytes instanceof Uint8Array ? e.bytes : new Uint8Array(e.bytes || 0);
    const adler = adler32(orig);

    let stored = orig;
    let isComp = false;
    if (compress && orig.length > 64) {
      const deflated = await zlibDeflate(orig);
      if (deflated.length < orig.length) {
        stored = deflated;
        isComp = true;
      }
    }

    const entryOffset = curOffset;
    payloadParts.push(stored);
    curOffset += stored.length;

    // 'info' sub-chunk: flags(4) + origSize(8) + packedSize(8) + nameLen(2) + utf16le name
    const nameUtf16 = encodeUtf16LE(cleanPath);
    const infoBody = new Uint8Array(22 + nameUtf16.length);
    const idv = new DataView(infoBody.buffer);
    idv.setUint32(0, 0, true); // flags = 0 (unencrypted)
    writeU64LE(idv, 4, orig.length);
    writeU64LE(idv, 12, stored.length);
    idv.setUint16(20, cleanPath.length, true);
    infoBody.set(nameUtf16, 22);

    // 'segm' sub-chunk: 1 segment (28 bytes)
    const segmBody = new Uint8Array(28);
    const sdv = new DataView(segmBody.buffer);
    sdv.setUint32(0, isComp ? 1 : 0, true);
    writeU64LE(sdv, 4, entryOffset);
    writeU64LE(sdv, 12, orig.length);
    writeU64LE(sdv, 20, stored.length);

    // 'adlr' sub-chunk: 4 bytes
    const adlrBody = new Uint8Array(4);
    new DataView(adlrBody.buffer).setUint32(0, adler, true);

    const filePayload = concatBytes([
      makeChunk('info', infoBody),
      makeChunk('segm', segmBody),
      makeChunk('adlr', adlrBody)
    ]);
    fileChunks.push(makeChunk('File', filePayload));
  }

  const rawIndex = concatBytes(fileChunks);
  const indexOffset = curOffset;
  writeU64LE(new DataView(header.buffer), 11, indexOffset);

  if (compressIndex) {
    const packedIndex = await zlibDeflate(rawIndex);
    const idxHdr = new Uint8Array(17);
    idxHdr[0] = 1; // compressed
    const dv = new DataView(idxHdr.buffer);
    writeU64LE(dv, 1, packedIndex.length);
    writeU64LE(dv, 9, rawIndex.length);
    payloadParts.push(idxHdr, packedIndex);
  } else {
    const idxHdr = new Uint8Array(9);
    idxHdr[0] = 0; // raw
    writeU64LE(new DataView(idxHdr.buffer), 1, rawIndex.length);
    payloadParts.push(idxHdr, rawIndex);
  }

  return concatBytes(payloadParts);
}

export const xp3Handler = {
  kind: 'xp3',
  label: 'Kirikiri (.xp3)',
  exts: ['.xp3'],
  detect: detectXp3,
  inspect: inspectXp3,
  extract: extractXp3Entry,
  pack: packXp3
};
