// Archive engine tests: SHA-1 / Adler-32, Artemis .pfs (pf6 & pf8 XOR), Kirikiri .xp3 (v1, v2, raw/zlib, encrypted guard),
// BlobSource random-access, and Archive <-> Script Engine round-trips.
import assert from 'node:assert/strict';
import { sha1, adler32, createBlobSource } from '../core/io/source.js';
import { detectArchive, inspectArchive, extractArchiveEntry, packArchive } from '../core/archives/index.js';
import { importScript, exportScript } from '../core/engines/index.js';
import { LINE_RE } from '../core/batch.js';

let pass = 0, fail = 0;
const t = async (n, f) => {
  try { await f(); pass++; console.log('  ok  ' + n); }
  catch (e) { fail++; console.log('FAIL  ' + n + '\n     ' + String(e.stack || e.message).split('\n').slice(0, 6).join('\n     ')); }
};
const enc = s => new TextEncoder().encode(s);
const dec = b => new TextDecoder('utf-8').decode(b);
const hex = u8 => [...u8].map(b => b.toString(16).padStart(2, '0')).join('');

await t('SHA-1 (FIPS 180-4 vectors) and Adler-32 checksum', async () => {
  assert.equal(hex(sha1(enc(''))), 'da39a3ee5e6b4b0d3255bfef95601890afd80709');
  assert.equal(hex(sha1(enc('abc'))), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  assert.equal(hex(sha1(enc('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))), '84983e441c3bd26ebaae4aa1f95129e5e54670f1');
  assert.equal(adler32(enc('Wikipedia')), 0x11E60398);
});

await t('PFS pf8 (SHA-1 XOR): pack -> detect -> inspect -> extract byte-identical', async () => {
  const payloadA = enc('Hello Artemis pf8! '.repeat(20));
  const payloadB = new Uint8Array([0, 1, 2, 3, 250, 251, 252, 253, 254, 255]);
  const packed = await packArchive('pfs', [
    { path: 'script/01_intro.ast', bytes: payloadA },
    { path: 'cg/bg/title.bin', bytes: payloadB }
  ], { version: '8' });

  const handler = await detectArchive(packed, 'root.pfs');
  assert.equal(handler && handler.kind, 'pfs');
  const info = await inspectArchive(packed, 'root.pfs');
  assert.equal(info.version, 'pf8');
  assert.equal(info.meta.xorEncrypted, true);
  assert.equal(info.entries.length, 2);
  assert.equal(info.entries[0].path, 'script/01_intro.ast');
  assert.equal(info.entries[1].path, 'cg/bg/title.bin');

  // Verify raw payload inside archive is actually XOR-obfuscated
  const rawSlice = packed.subarray(info.entries[0].offset, info.entries[0].offset + payloadA.length);
  assert.notDeepEqual([...rawSlice], [...payloadA], 'pf8 payload is XOR-encoded on disk');

  const outA = await extractArchiveEntry(packed, info, info.entries[0]);
  const outB = await extractArchiveEntry(packed, info, info.entries[1]);
  assert.deepEqual([...outA], [...payloadA]);
  assert.deepEqual([...outB], [...payloadB]);
});

await t('PFS pf6 (plain): pack -> inspect -> extract byte-identical', async () => {
  const data = enc('Plain pf6 script content');
  const packed = await packArchive('pfs', [{ path: 'scenario/test.ast', bytes: data }], { version: '6' });
  const info = await inspectArchive(packed, 'root.pfs');
  assert.equal(info.version, 'pf6');
  assert.equal(info.meta.xorEncrypted, false);
  const out = await extractArchiveEntry(packed, info, info.entries[0]);
  assert.deepEqual([...out], [...data]);
});

await t('XP3 (zlib compressed + raw small file): pack -> detect -> inspect -> extract', async () => {
  const bigScript = enc('*start\r\n#太郎\r\n「こんにちは、世界！」[p]\r\n'.repeat(40));
  const tinyFile = enc('tiny');
  const packed = await packArchive('xp3', [
    { path: 'scenario/ch01/intro.ks', bytes: bigScript },
    { path: 'config/flag.txt', bytes: tinyFile }
  ], { compress: true, compressIndex: true });

  const handler = await detectArchive(packed, 'patch.xp3');
  assert.equal(handler && handler.kind, 'xp3');
  const info = await inspectArchive(packed, 'patch.xp3');
  assert.equal(info.kind, 'xp3');
  assert.equal(info.meta.indexCompressed, true);
  assert.equal(info.entries.length, 2);
  assert.equal(info.entries[0].compressed, true, 'compressible entry stored with zlib');
  assert.equal(info.entries[1].compressed, false, 'tiny entry stored raw');
  assert.equal(info.entries[0].adler, adler32(bigScript));

  const outBig = await extractArchiveEntry(packed, info, info.entries[0]);
  const outTiny = await extractArchiveEntry(packed, info, info.entries[1]);
  assert.deepEqual([...outBig], [...bigScript]);
  assert.deepEqual([...outTiny], [...tinyFile]);
});

await t('XP3 v2 minor header & BlobSource random-access reading', async () => {
  const sample = enc('XP3 v2 test data '.repeat(15));
  const v1 = await packArchive('xp3', [{ path: 'data/msg.ks', bytes: sample }], { compress: true, compressIndex: false });
  // Convert v1 header (19 bytes) to v2 extended header (40 bytes) by shifting offsets +21
  const v1Dv = new DataView(v1.buffer, v1.byteOffset, v1.byteLength);
  const oldIdxOff = v1Dv.getUint32(11, true);
  const payload = v1.subarray(19, oldIdxOff);
  const idxRaw = new Uint8Array(v1.subarray(oldIdxOff));
  // Patch the single segment offset inside raw index ('segm' chunk -> +4 is uint64 offset)
  let segOffPos = -1;
  for (let i = 0; i < idxRaw.length - 4; i++) {
    if (idxRaw[i] === 0x73 && idxRaw[i + 1] === 0x65 && idxRaw[i + 2] === 0x67 && idxRaw[i + 3] === 0x6D) {
      segOffPos = i + 12 + 4;
      break;
    }
  }
  assert.ok(segOffPos > 0, 'found segm chunk');
  const idxDv = new DataView(idxRaw.buffer);
  idxDv.setUint32(segOffPos, idxDv.getUint32(segOffPos, true) + 21, true);

  const v2Hdr = new Uint8Array(40);
  v2Hdr.set(v1.subarray(0, 11), 0);
  const hdv = new DataView(v2Hdr.buffer);
  hdv.setUint32(11, 0x17, true);
  hdv.setUint32(19, 1, true); // minorVersion = 1
  v2Hdr[23] = 0x80;           // continue flag
  hdv.setUint32(32, 40 + payload.length, true); // realIndexOffset

  const v2Buf = new Uint8Array(40 + payload.length + idxRaw.length);
  v2Buf.set(v2Hdr, 0);
  v2Buf.set(payload, 40);
  v2Buf.set(idxRaw, 40 + payload.length);

  // Test via BlobSource (File.slice random access)
  const blobSrc = createBlobSource(new Blob([v2Buf]), 'data_v2.xp3');
  const info = await inspectArchive(blobSrc);
  assert.equal(info.version, 'xp3-v2');
  assert.equal(info.entries.length, 1);
  const out = await extractArchiveEntry(blobSrc, info, info.entries[0]);
  assert.deepEqual([...out], [...sample]);
});

await t('XP3 encrypted entry flag is detected and rejected cleanly', async () => {
  const v1 = await packArchive('xp3', [{ path: 'enc.ks', bytes: enc('secret') }], { compress: false, compressIndex: false });
  // Set protected flag (0x80000000) in 'info' sub-chunk
  let infoFlagPos = -1;
  for (let i = 19; i < v1.length - 16; i++) {
    if (v1[i] === 0x69 && v1[i + 1] === 0x6E && v1[i + 2] === 0x66 && v1[i + 3] === 0x6F) {
      infoFlagPos = i + 12;
      break;
    }
  }
  assert.ok(infoFlagPos > 0);
  new DataView(v1.buffer, v1.byteOffset, v1.byteLength).setUint32(infoFlagPos, 0x80000000, true);
  const info = await inspectArchive(v1, 'protected.xp3');
  assert.equal(info.entries[0].encrypted, true);
  assert.equal(info.meta.encryptedCount, 1);
  await assert.rejects(() => extractArchiveEntry(v1, info, info.entries[0]), /encrypted/i);
});

await t('End-to-end: PFS -> extract .ast -> translate -> repack .ast -> pack root.pfs.001 patch', async () => {
  const ast = 'astver = 2.0\nastname = "ast"\nast = {\n\tblock_00000 = {\n\t\ttext = {\n\t\t\tja = {\n\t\t\t\t{ name = {"妃愛"}, "「おはよう」", {"rt2"}, },\n\t\t\t},\n\t\t},\n\t},\n}\n';
  const origPfs = await packArchive('pfs', [{ path: 'script/001.ast', bytes: enc(ast) }], { version: '8' });
  const info = await inspectArchive(origPfs, 'root.pfs');
  const astBytes = await extractArchiveEntry(origPfs, info, info.entries[0]);

  const ex = await importScript('001.ast', astBytes, { astLang: 'id' });
  assert.equal(ex.entryCount, 1);
  const idx = LINE_RE.exec(ex.lines[0])[1];
  const repackedAst = await exportScript({ kind: ex.kind, meta: ex.meta, bytes: astBytes, tagStore: ex.tagStore }, { [idx]: ['Hiyori', '「Selamat pagi」'] });
  const patchPfs = await packArchive('pfs', [{ path: info.entries[0].path, bytes: repackedAst }], { version: '8' });

  const patchInfo = await inspectArchive(patchPfs, 'root.pfs.001');
  const finalAstBytes = await extractArchiveEntry(patchPfs, patchInfo, patchInfo.entries[0]);
  const finalAst = dec(finalAstBytes);
  assert.ok(finalAst.includes('Selamat pagi'), 'patched PFS contains translated .ast');
  const reimp = await importScript('001.ast', finalAstBytes);
  assert.equal(reimp.entryCount, 1);
  assert.ok(reimp.lines[0].includes('Selamat pagi'), 're-imported .ast preserves translation');
});

console.log(`\narchive tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
