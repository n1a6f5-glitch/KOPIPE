// core/io/source.js – Platform-agnostic Random-Access I/O sources (Browser File.slice, Buffer, Node/Tauri adapters)
// plus zero-dependency binary helpers (SHA-1, Adler-32, zlib inflate/deflate).

export function createBufferSource(bytes, name = 'archive.bin') {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return {
    kind: 'buffer',
    name,
    size: u8.byteLength,
    async read(offset, length) {
      const start = Math.max(0, Math.min(u8.byteLength, Number(offset) || 0));
      const end = Math.max(start, Math.min(u8.byteLength, start + (Number(length) || 0)));
      return u8.subarray(start, end);
    }
  };
}

export function createBlobSource(blob, name) {
  const fname = name || (blob && blob.name) || 'archive.bin';
  const size = blob ? Number(blob.size || 0) : 0;
  return {
    kind: 'blob',
    name: fname,
    size,
    async read(offset, length) {
      const start = Math.max(0, Math.min(size, Number(offset) || 0));
      const end = Math.max(start, Math.min(size, start + (Number(length) || 0)));
      if (end <= start) return new Uint8Array(0);
      const ab = await blob.slice(start, end).arrayBuffer();
      return new Uint8Array(ab);
    }
  };
}

export function createArchiveSource(input, name) {
  if (!input) throw new Error('Archive source is required');
  if (typeof input.read === 'function' && typeof input.size === 'number') return input;
  if (typeof Blob !== 'undefined' && input instanceof Blob) return createBlobSource(input, name);
  if (input instanceof Uint8Array || input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    const u8 = input instanceof Uint8Array
      ? input
      : (input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    return createBufferSource(u8, name);
  }
  throw new Error('Unsupported archive source type');
}

export function concatBytes(chunks) {
  let total = 0;
  for (let i = 0; i < chunks.length; i++) total += chunks[i].byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], pos);
    pos += chunks[i].byteLength;
  }
  return out;
}

export function adler32(u8) {
  let s1 = 1;
  let s2 = 0;
  const MOD = 65521;
  for (let i = 0; i < u8.length; i++) {
    s1 += u8[i];
    if (s1 >= MOD) s1 -= MOD;
    s2 += s1;
    if (s2 >= MOD) s2 -= MOD;
  }
  return ((s2 << 16) | s1) >>> 0;
}

// Pure-JS SHA-1 (FIPS 180-4) so PFS pf8 XOR key derivation works everywhere (HTTP, HTTPS, Worker, Node, Tauri).
export function sha1(input) {
  const data = input instanceof Uint8Array ? input : new Uint8Array(input);
  const len = data.length;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const padLen = ((len + 9 + 63) & ~63);
  const buf = new Uint8Array(padLen);
  buf.set(data, 0);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(padLen - 8, bitLenHi, false);
  dv.setUint32(padLen - 4, bitLenLo, false);

  let h0 = 0x67452301;
  let h1 = 0xEFCDAB89;
  let h2 = 0x98BADCFE;
  let h3 = 0x10325476;
  let h4 = 0xC3D2E1F0;
  const w = new Uint32Array(80);

  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 80; i++) {
      const t = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = ((t << 1) | (t >>> 31)) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      let f, k;
      if (i < 20) { f = (b & c) | ((~b) & d); k = 0x5A827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
      else { f = b ^ c ^ d; k = 0xCA62C1D6; }
      const temp = ((((a << 5) | (a >>> 27)) >>> 0) + f + e + k + w[i]) >>> 0;
      e = d; d = c; c = ((b << 30) | (b >>> 2)) >>> 0; b = a; a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = new Uint8Array(20);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, h0, false);
  odv.setUint32(4, h1, false);
  odv.setUint32(8, h2, false);
  odv.setUint32(12, h3, false);
  odv.setUint32(16, h4, false);
  return out;
}

export async function zlibInflate(u8) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream is not supported in this runtime');
  }
  const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function zlibDeflate(u8) {
  if (typeof CompressionStream === 'undefined') {
    throw new Error('CompressionStream is not supported in this runtime');
  }
  const stream = new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
