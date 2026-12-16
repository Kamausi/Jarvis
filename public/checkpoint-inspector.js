/* Portable, read-only SafeTensors inspector. SHA-256 is incremental so large
   checkpoints never have to fit into one ArrayBuffer. No network or evaluation. */
(function installCheckpointInspector(root) {
  'use strict';
  const MiB = 1024 * 1024;
  const limits = Object.freeze({file: 16 * 1024 * MiB, header: 4 * MiB, chunk: MiB, tensors: 32768, rank: 64});
  const widths = Object.freeze({F16: 2, BF16: 2, F32: 4, F64: 8, BOOL: 1,
    U8: 1, I8: 1, U16: 2, I16: 2, U32: 4, I32: 4, U64: 8, I64: 8});
  const fail = message => { throw new Error(message); };

  // SHA-256, FIPS 180-4, sections 4.1.2, 4.2.2, 5.3.3 and 6.2.
  const K = new Uint32Array([
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  ]);
  const rotate = (word, n) => (word >>> n) | (word << (32 - n));
  class Sha256 {
    constructor() {
      this.state = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
        0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
      this.words = new Uint32Array(64);
      this.tail = new Uint8Array(64);
      this.bytes = 0;
    }
    compress(data, start) {
      const w = this.words, s = this.state;
      for (let i = 0, j = start; i < 16; ++i, j += 4) {
        w[i] = data[j] << 24 | data[j+1] << 16 | data[j+2] << 8 | data[j+3];
      }
      for (let i = 16; i < 64; ++i) {
        const x = w[i-15], y = w[i-2];
        const low = rotate(x,7) ^ rotate(x,18) ^ x >>> 3;
        const high = rotate(y,17) ^ rotate(y,19) ^ y >>> 10;
        w[i] = w[i-16] + low + w[i-7] + high;
      }
      let a=s[0], b=s[1], c=s[2], d=s[3], e=s[4], f=s[5], g=s[6], h=s[7];
      for (let i = 0; i < 64; ++i) {
        const u = rotate(e,6) ^ rotate(e,11) ^ rotate(e,25);
        const v = rotate(a,2) ^ rotate(a,13) ^ rotate(a,22);
        const t1 = h + u + ((e & f) ^ (~e & g)) + K[i] + w[i];
        const t2 = v + ((a & b) ^ (a & c) ^ (b & c));
        h=g; g=f; f=e; e=(d+t1)|0; d=c; c=b; b=a; a=(t1+t2)|0;
      }
      s[0]+=a; s[1]+=b; s[2]+=c; s[3]+=d; s[4]+=e; s[5]+=f; s[6]+=g; s[7]+=h;
    }
    push(bytes) {
      const used = this.bytes % 64;
      this.bytes += bytes.length;
      let start = 0;
      if (used) {
        start = Math.min(64 - used, bytes.length);
        this.tail.set(bytes.subarray(0, start), used);
        if (used + start < 64) return;
        this.compress(this.tail, 0);
      }
      for (; start + 64 <= bytes.length; start += 64) this.compress(bytes, start);
      this.tail.set(bytes.subarray(start), 0);
    }
    hex() {
      const pad = new Uint8Array(64 - ((this.bytes + 8) % 64) + 8);
      pad[0] = 0x80;
      const view = new DataView(pad.buffer);
      view.setUint32(pad.length - 8, Math.floor(this.bytes / 0x20000000));
      view.setUint32(pad.length - 4, this.bytes * 8);
      this.push(pad);
      return Array.from(this.state, x => x.toString(16).padStart(8, '0')).join('');
    }
  }

  // JSON.parse alone accepts repeated keys and rounds near-integer numeric
  // literals. Reject ambiguity before parsing. SafeTensors needs only three
  // levels of structure, string metadata, and nonnegative integer literals.
  function parseHeader(bytes) {
    if (bytes[0] !== 123) fail('Expected a SafeTensors JSON object.');
    let raw;
    try { raw = new TextDecoder('utf-8', {fatal:true}).decode(bytes); }
    catch { fail('Invalid UTF-8 header.'); }
    const levels = [];
    for (let i = 0; i < raw.length; ++i) {
      const c = raw[i];
      if (c === '"') {
        const begin = i;
        while (++i < raw.length && raw[i] !== '"') {
          if (raw[i] === '\\') ++i;
        }
        if (i >= raw.length) fail('Unterminated header string.');
        let after = i+1;
        while (after < raw.length && /[ \t\r\n]/.test(raw[after])) ++after;
        if (raw[after] === ':') {
          const keys = levels[levels.length-1];
          if (!keys) fail('Invalid header key.');
          const key = JSON.parse(raw.slice(begin, i+1));
          if (keys.has(key)) fail('Duplicate key in SafeTensors header.');
          if (keys.size >= limits.tensors + 1) fail('Too many header entries.');
          keys.add(key);
        }
      } else if (c === '{' || c === '[') {
        levels.push(c === '{' ? new Set() : null);
        if (levels.length > 3) fail('Nested header exceeds supported structure.');
      } else if (c === '}' || c === ']') {
        if (!levels.length) fail('Invalid header structure.');
        levels.pop();
      } else if (!/[0-9:, \t\r\n]/.test(c)) {
        fail('Expected strings and unsigned integers in SafeTensors header.');
      }
    }
    let header;
    try { header = JSON.parse(raw); }
    catch { fail('Invalid SafeTensors JSON header.'); }
    return header;
  }

  const uint = n => Number.isSafeInteger(n) && n >= 0;
  function schemaOf(header, payloadBytes) {
    const schema = [], spans = [], dtypes = {};
    let parameters = 0, floatParameters = 0, blocks256 = 0;
    for (const name of Object.keys(header).sort()) {
      const value = header[name];
      if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Invalid tensor record.');
      if (name === '__metadata__') {
        if (!Object.values(value).every(v => typeof v === 'string')) fail('Metadata must contain strings.');
        continue;
      }
      if (schema.length >= limits.tensors) fail('More than 32,768 tensors.');
      if (/[\ud800-\udfff]/u.test(name)) fail('Invalid tensor name.');
      const {dtype,shape,data_offsets:offsets} = value;
      if (Object.keys(value).length !== 3 || typeof dtype !== 'string' ||
          !Object.prototype.hasOwnProperty.call(widths, dtype)) fail('Unsupported tensor dtype or record.');
      if (!Array.isArray(shape) || shape.length > limits.rank || !shape.every(uint)) fail('Invalid tensor shape.');
      if (!Array.isArray(offsets) || offsets.length !== 2 || !offsets.every(uint)) fail('Invalid tensor offsets.');
      const [start,end] = offsets, width = widths[dtype];
      let elements = 1;
      for (const size of shape) {
        elements *= size;
        if (!uint(elements)) fail('Tensor size overflow.');
      }
      if (end < start || end > payloadBytes || end - start !== elements * width) fail('Shape and byte range disagree.');
      const floating = dtype[0] === 'F' || dtype === 'BF16';
      parameters += elements;
      dtypes[dtype] = (dtypes[dtype] || 0) + 1;
      if (floating) {
        floatParameters += elements;
        blocks256 += Math.ceil(elements / 256);
      }
      schema.push([name,shape,dtype]);
      spans.push({start,end,width,dtype,floating});
    }
    if (!schema.length || !parameters) fail('No tensor data in this checkpoint.');
    spans.sort((a,b) => a.start - b.start || a.end - b.end);
    let cursor = 0;
    for (const span of spans) {
      if (span.start !== cursor) fail('Tensor ranges overlap or leave a gap.');
      cursor = span.end;
    }
    if (cursor !== payloadBytes) fail('Trailing bytes outside tensor ranges.');
    const layout = new Sha256();
    layout.push(new TextEncoder().encode(JSON.stringify(schema)));
    return {spans:spans.filter(s => s.end > s.start), stats:{
      tensors:schema.length, parameters, floatParameters, structureHash:layout.hex(), dtypes, blocks256
    }};
  }

  // Weight statistics only. Each floating value contributes to its signed
  // magnitude bin with exponent clamped to [-24, 7]. Bin 0 holds signed zeros.
  // No learned parameters, training labels, or inferred task semantics.
  function countFloats(view, start, end, dtype, histogram) {
    const width = widths[dtype];
    const mantissa = dtype === 'F16' ? 10 : dtype === 'BF16' ? 7 : dtype === 'F32' ? 23 : 20;
    const maxExponent = dtype === 'F16' ? 31 : dtype === 'F64' ? 2047 : 255;
    const bias = maxExponent >>> 1;
    const mask = width === 2 ? 0x7fff : 0x7fffffff;
    for (let i = start; i < end; i += width) {
      const bits = width === 2 ? view.getUint16(i,true) : view.getUint32(i + width - 4,true);
      const magnitude = bits & mask;
      if (!magnitude && (width !== 8 || !view.getUint32(i,true))) { ++histogram[0]; continue; }
      const field = magnitude >>> mantissa;
      if (field === maxExponent) fail('A floating tensor contains NaN or infinity.');
      // Only half-precision subnormals can exceed the bottom bin.
      const exponent = field ? field - bias : dtype === 'F16' ? 7 - Math.clz32(magnitude) : -24;
      ++histogram[1 + (bits > mask ? 32 : 0) + Math.min(31,Math.max(0,exponent+24))];
    }
  }

  async function inspect(file, {onProgress,signal} = {}) {
    if (!file || typeof file.slice !== 'function' || !uint(file.size) || file.size < 10) fail('Choose a complete SafeTensors file.');
    if (file.name !== undefined && !/\.safetensors$/i.test(file.name)) fail('Choose a .safetensors checkpoint.');
    if (file.size > limits.file) fail('The local inspector accepts files up to 16 GiB.');
    const hash = new Sha256();
    const check = () => {
      if (signal?.aborted) throw new DOMException('Inspection cancelled.','AbortError');
    };
    async function read(start, end) {
      check();
      const bytes = new Uint8Array(await file.slice(start,end).arrayBuffer());
      check();
      if (bytes.length !== end - start) fail('Short checkpoint read.');
      hash.push(bytes);
      onProgress?.(end / file.size);
      check();
      return bytes;
    }
    check();
    onProgress?.(0);
    const prefix = new DataView((await read(0,8)).buffer);
    const length = prefix.getUint32(0,true);
    if (prefix.getUint32(4,true) || length < 2 || length > limits.header || length > file.size - 8) {
      fail('Expected a complete SafeTensors header up to 4 MiB.');
    }
    const header = new Uint8Array(length);
    for (let i = 0; i < length; i += limits.chunk) {
      header.set(await read(8+i, 8+Math.min(length,i+limits.chunk)), i);
    }
    const dataStart = 8+length, payloadBytes = file.size - dataStart;
    const {spans, stats} = schemaOf(parseHeader(header),payloadBytes);
    const histogram = new Float64Array(65);
    for (let offset = 0, first = 0; offset < payloadBytes;) {
      let stop = Math.min(payloadBytes,offset+limits.chunk), crossing = first;
      while (crossing < spans.length && spans[crossing].end <= stop) ++crossing;
      // Snap reads to whole elements even when preceding tensors are unaligned.
      if (crossing < spans.length) stop -= (stop - spans[crossing].start) % spans[crossing].width;
      const view = new DataView((await read(dataStart+offset,dataStart+stop)).buffer);
      while (first < spans.length && spans[first].start < stop) {
        const span = spans[first];
        if (span.floating) countFloats(view, Math.max(span.start-offset,0), Math.min(span.end,stop)-offset, span.dtype, histogram);
        if (span.end > stop) break;
        ++first;
      }
      offset = stop;
    }
    const norm = Math.hypot(...histogram);
    return {name:file.name || 'checkpoint.safetensors', bytes:file.size, sha256:hash.hex(), ...stats,
      summaryVector:norm ? Array.from(histogram,x=>x/norm) : null};
  }
  const inspector = Object.freeze({inspect, limits});
  root.CheckpointInspector = inspector;
  if (typeof module === 'object' && module.exports) module.exports = inspector;
})(globalThis);
