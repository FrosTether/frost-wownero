import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as S from '../web/sine4.js';

test('fixed seed gives the FrostQore address (matches Rust fips204 keygen_from_seed)', () => {
  const w = S.walletFromSeed(new Uint8Array(32).fill(7));
  assert.equal(w.address, '4ee99a65d93cc22aa842df62516cc772c60f4fef01168ee2c615022e71f3fd49');
});

test('key sine round trip through a WAV file', () => {
  const seed = S.newSeed();
  const wav = S.toWav(S.render('key', seed));
  assert.equal(wav.length, 44 + S.FRAMES * 4);
  const { samples, rate } = S.fromWav(wav);
  assert.equal(samples.length / rate, 4);
  assert.deepEqual(S.decode('key', samples, rate), seed);
});

test('finds the wallet after extra silence and at 44.1 kHz', () => {
  const seed = S.newSeed();
  const [L] = S.render('key', seed, 44100);
  const padded = new Float32Array(L.length + 30000);
  padded.set(L, 12345);
  assert.deepEqual(S.decode('key', padded, 44100), seed);
});

test('address sine decodes to the address, and is not a key', () => {
  const w = S.walletFromSeed(S.newSeed());
  const [L] = S.render('address', S.unhex(w.address));
  assert.equal(S.hex(S.decode('address', L)), w.address);
  assert.throws(() => S.decode('key', L));
});

test('a damaged recording is rejected, not misread', () => {
  const [L] = S.render('key', S.newSeed());
  for (let i = 19200 + 4800 * 5; i < 19200 + 4800 * 6; i++) L[i] = 0.5 * Math.sin(i * 0.37);
  assert.throws(() => S.decode('key', L), /no SINE4/);
});
