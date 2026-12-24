// SINE4: a wallet that is exactly four seconds of sine tones.
//
// The tones carry a 32-byte ML-DSA-65 seed (FIPS 204, the same quantum-safe
// suite 0x0101 that FrostQore uses). The seed comes from the operating
// system's random generator. The sound only stores it, so the wallet is as
// strong as 256 random bits, not as weak as a few guessable frequencies.
//
// Layout at 48 kHz, stereo, 16-bit (192,000 frames, 4.000 s):
//   0.00-0.35 s  preamble tone (741 Hz for a private key, 528 Hz for an address)
//   0.40-4.00 s  36 slots of 0.1 s: 80 ms of two tones, then 20 ms of silence
// Each slot is one byte: high nibble at 1000 + 100*n Hz, low nibble at
// 3000 + 100*n Hz. The 36 bytes are 32 payload bytes and a 4-byte check,
// SHA3-256(domain || payload)[0..4]. The right channel repeats every tone
// 40 Hz higher, so headphones hear a 40 Hz binaural beat. Decoders read the
// left channel only.
import { ml_dsa65, sha3_256 } from './vendor/pq.js';

export const RATE = 48000;
export const SECONDS = 4;
export const FRAMES = RATE * SECONDS;
export const BEAT_HZ = 40;
export const KINDS = {
  key: { preamble: 741, domain: 'MQOIN_SINE4_KEY_V1' },
  address: { preamble: 528, domain: 'MQOIN_SINE4_ADDR_V1' },
};
const SLOT = 0.1, TONE = 0.08, RAMP = 0.005, PRE_END = 0.35, DATA_START = 0.4;
const HI_BASE = 1000, LO_BASE = 3000, STEP = 100, AMP = 0.38;
const enc = new TextEncoder();

export const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const unhex = (s) => {
  if (!/^([0-9a-f]{2})*$/i.test(s)) throw new Error('not hex');
  return Uint8Array.from(s.match(/../g) || [], (h) => parseInt(h, 16));
};
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

export function check(kind, payload) {
  return sha3_256(concat(enc.encode(KINDS[kind].domain), payload)).slice(0, 4);
}

// FrostQore owner lock: SHA3-256("QOIN_LOCK_V2" || 0x0101 || ML-DSA-65 public key).
export function lockOf(publicKey) {
  return sha3_256(concat(enc.encode('QOIN_LOCK_V2'), Uint8Array.of(0x01, 0x01), publicKey));
}

export function walletFromSeed(seed) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('seed must be 32 bytes');
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  return { seed, publicKey, secretKey, address: hex(lockOf(publicKey)) };
}

export function newSeed() {
  const seed = new Uint8Array(32);
  crypto.getRandomValues(seed);
  return seed;
}

// Returns [left, right] Float32Arrays of FRAMES samples.
export function render(kind, payload, rate = RATE) {
  if (payload.length !== 32) throw new Error('payload must be 32 bytes');
  const bytes = concat(payload, check(kind, payload));
  const n = Math.round(rate * SECONDS);
  const L = new Float32Array(n), R = new Float32Array(n);
  const tone = (start, len, freqs) => {
    const s0 = Math.round(start * rate), m = Math.round(len * rate), ramp = Math.round(RAMP * rate);
    for (let i = 0; i < m; i++) {
      const env = Math.min(1, i / ramp, (m - 1 - i) / ramp);
      const t = i / rate;
      let l = 0, r = 0;
      for (const f of freqs) {
        l += Math.sin(2 * Math.PI * f * t);
        r += Math.sin(2 * Math.PI * (f + BEAT_HZ) * t);
      }
      L[s0 + i] = AMP * env * l;
      R[s0 + i] = AMP * env * r;
    }
  };
  tone(0, PRE_END, [KINDS[kind].preamble]);
  bytes.forEach((b, k) => tone(DATA_START + k * SLOT, TONE, [HI_BASE + STEP * (b >> 4), LO_BASE + STEP * (b & 15)]));
  return [L, R];
}

function power(x, from, to, freq, rate) {
  const w = 2 * Math.PI * freq / rate, c = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = from; i < to; i++) { const s = x[i] + c * s1 - s2; s2 = s1; s1 = s; }
  return s1 * s1 + s2 * s2 - c * s1 * s2;
}

function decodeAt(kind, x, o, rate) {
  const bytes = new Uint8Array(36);
  for (let k = 0; k < 36; k++) {
    const a = o + Math.round((DATA_START + k * SLOT + 0.01) * rate);
    const b = o + Math.round((DATA_START + k * SLOT + 0.07) * rate);
    if (b > x.length) return null;
    let hi = 0, lo = 0, ph = -1, pl = -1;
    for (let d = 0; d < 16; d++) {
      const p1 = power(x, a, b, HI_BASE + STEP * d, rate);
      const p2 = power(x, a, b, LO_BASE + STEP * d, rate);
      if (p1 > ph) { ph = p1; hi = d; }
      if (p2 > pl) { pl = p2; lo = d; }
    }
    bytes[k] = (hi << 4) | lo;
  }
  const payload = bytes.slice(0, 32), sum = check(kind, payload);
  return sum.every((v, i) => v === bytes[32 + i]) ? payload : null;
}

// x: mono or left-channel samples. Finds the start even if the recording has
// extra silence before it. Returns the 32-byte payload, or throws.
export function decode(kind, x, rate = RATE) {
  const need = Math.round(SECONDS * rate);
  if (x.length < need - Math.round(0.02 * rate)) throw new Error('recording is shorter than 4 seconds');
  const hit = decodeAt(kind, x, 0, rate);
  if (hit) return hit;
  const pre = KINDS[kind].preamble, step = Math.round(0.005 * rate);
  const span = Math.max(0, x.length - need);
  let best = 0, bestScore = -1;
  for (let o = 0; o <= span; o += step) {
    const s = power(x, o + Math.round(0.05 * rate), o + Math.round(0.3 * rate), pre, rate);
    if (s > bestScore) { bestScore = s; best = o; }
  }
  const ms = Math.round(0.001 * rate);
  for (let d = 0; d <= 30; d++) {
    for (const o of [best + d * ms, best - d * ms]) {
      if (o < 0 || o > span) continue;
      const p = decodeAt(kind, x, o, rate);
      if (p) return p;
    }
  }
  throw new Error(kind === 'key'
    ? 'no SINE4 wallet key found in this sound (wrong file, or it was damaged or compressed)'
    : 'no SINE4 address found in this sound');
}

// 16-bit stereo PCM WAV bytes.
export function toWav([L, R], rate = RATE) {
  const n = L.length, buf = new ArrayBuffer(44 + n * 4), v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 4, true); v.setUint16(32, 4, true);
  v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 4, true);
  for (let i = 0; i < n; i++) {
    v.setInt16(44 + i * 4, Math.max(-32767, Math.min(32767, Math.round(L[i] * 32767))), true);
    v.setInt16(46 + i * 4, Math.max(-32767, Math.min(32767, Math.round(R[i] * 32767))), true);
  }
  return new Uint8Array(buf);
}

// Minimal PCM WAV reader (8/16/24/32-bit int, 32-bit float). Returns left channel.
export function fromWav(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o) => String.fromCharCode(...bytes.slice(o, o + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');
  let o = 12, fmt = null;
  while (o + 8 <= bytes.length) {
    const id = tag(o), size = v.getUint32(o + 4, true), body = o + 8;
    if (id === 'fmt ') {
      fmt = { format: v.getUint16(body, true), channels: v.getUint16(body + 2, true),
        rate: v.getUint32(body + 4, true), bits: v.getUint16(body + 14, true) };
      if (fmt.format === 0xfffe && size >= 26) fmt.format = v.getUint16(body + 24, true);
    } else if (id === 'data' && fmt) {
      const bps = fmt.bits / 8, frame = bps * fmt.channels;
      const n = Math.floor(Math.min(size, bytes.length - body) / frame), x = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const p = body + i * frame;
        if (fmt.format === 3 && fmt.bits === 32) x[i] = v.getFloat32(p, true);
        else if (fmt.bits === 16) x[i] = v.getInt16(p, true) / 32768;
        else if (fmt.bits === 24) x[i] = ((v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getInt8(p + 2) << 16))) / 8388608;
        else if (fmt.bits === 32) x[i] = v.getInt32(p, true) / 2147483648;
        else if (fmt.bits === 8) x[i] = (v.getUint8(p) - 128) / 128;
        else throw new Error('unsupported WAV sample format');
      }
      return { samples: x, rate: fmt.rate };
    }
    o = body + size + (size & 1);
  }
  throw new Error('WAV file has no audio data');
}
