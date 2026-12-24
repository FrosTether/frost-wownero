//! sinewallet: FrostQoin wallets that are exactly four seconds of sine tones.
//!
//!   sinewallet new KEY.wav               make a quantum-safe key and save it as sound
//!   sinewallet address KEY.wav           print the address of a key sound
//!   sinewallet public KEY.wav ADDR.wav   write the shareable address sound
//!   sinewallet read-address ADDR.wav     print the address an address sound carries
//!   sinewallet export KEY.wav OUT.wallet write a qoinlocker wallet file (QDEVSK01)
//!
//! The key sound holds a 32-byte ML-DSA-65 seed (FIPS 204, FrostQore suite 0x0101).
//! Anyone with the key sound can spend. Keep it private, like a paper backup.
//! The sound format (SINE4 v1) is described in mqoin/docs/SINE4.md.
use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::{aead::{Aead, Payload}, KeyInit, XChaCha20Poly1305};
use fips204::{ml_dsa_65, traits::*};
use rand_core::{OsRng, RngCore};
use sha3::{Digest, Sha3_256};
use std::{f64::consts::PI, fs, io::Write, os::unix::fs::OpenOptionsExt, path::Path, process::exit};
use zeroize::Zeroizing;

const RATE: u32 = 48_000;
const SECONDS: f64 = 4.0;
const BEAT: f64 = 40.0;
const SLOT: f64 = 0.1;
const TONE: f64 = 0.08;
const RAMP: f64 = 0.005;
const PRE_END: f64 = 0.35;
const DATA_START: f64 = 0.4;
const AMP: f64 = 0.38;

#[derive(Clone, Copy)]
enum Kind { Key, Address }
impl Kind {
    fn preamble(self) -> f64 { match self { Kind::Key => 741.0, Kind::Address => 528.0 } }
    fn domain(self) -> &'static [u8] { match self { Kind::Key => b"MQOIN_SINE4_KEY_V1", Kind::Address => b"MQOIN_SINE4_ADDR_V1" } }
}

type R<T> = Result<T, String>;

fn check(kind: Kind, payload: &[u8]) -> [u8; 4] {
    let mut h = Sha3_256::new();
    h.update(kind.domain());
    h.update(payload);
    h.finalize()[..4].try_into().unwrap()
}

fn render(kind: Kind, payload: &[u8; 32]) -> (Vec<f64>, Vec<f64>) {
    let n = (RATE as f64 * SECONDS).round() as usize;
    let (mut l, mut r) = (vec![0.0; n], vec![0.0; n]);
    let rate = RATE as f64;
    let mut tone = |start: f64, len: f64, freqs: &[f64]| {
        let (s0, m, ramp) = ((start * rate).round() as usize, (len * rate).round() as usize, (RAMP * rate).round() as f64);
        for i in 0..m {
            let env = (i as f64 / ramp).min((m - 1 - i) as f64 / ramp).min(1.0);
            let t = i as f64 / rate;
            let (mut a, mut b) = (0.0, 0.0);
            for f in freqs {
                a += (2.0 * PI * f * t).sin();
                b += (2.0 * PI * (f + BEAT) * t).sin();
            }
            l[s0 + i] = AMP * env * a;
            r[s0 + i] = AMP * env * b;
        }
    };
    tone(0.0, PRE_END, &[kind.preamble()]);
    let sum = check(kind, payload);
    for (k, b) in payload.iter().chain(sum.iter()).enumerate() {
        let hi = 1000.0 + 100.0 * (b >> 4) as f64;
        let lo = 3000.0 + 100.0 * (b & 15) as f64;
        tone(DATA_START + k as f64 * SLOT, TONE, &[hi, lo]);
    }
    (l, r)
}

fn power(x: &[f64], from: usize, to: usize, freq: f64, rate: f64) -> f64 {
    let c = 2.0 * (2.0 * PI * freq / rate).cos();
    let (mut s1, mut s2) = (0.0, 0.0);
    for v in &x[from..to] {
        let s = v + c * s1 - s2;
        s2 = s1;
        s1 = s;
    }
    s1 * s1 + s2 * s2 - c * s1 * s2
}

fn decode_at(kind: Kind, x: &[f64], o: usize, rate: f64) -> Option<[u8; 32]> {
    let mut bytes = [0u8; 36];
    for (k, out) in bytes.iter_mut().enumerate() {
        let a = o + ((DATA_START + k as f64 * SLOT + 0.01) * rate).round() as usize;
        let b = o + ((DATA_START + k as f64 * SLOT + 0.07) * rate).round() as usize;
        if b > x.len() { return None; }
        let pick = |base: f64| (0..16u8).max_by(|&p, &q| {
            power(x, a, b, base + 100.0 * p as f64, rate).total_cmp(&power(x, a, b, base + 100.0 * q as f64, rate))
        }).unwrap();
        *out = (pick(1000.0) << 4) | pick(3000.0);
    }
    let payload: [u8; 32] = bytes[..32].try_into().unwrap();
    (check(kind, &payload) == bytes[32..]).then_some(payload)
}

fn decode(kind: Kind, x: &[f64], rate: u32) -> R<[u8; 32]> {
    let rate = rate as f64;
    let need = (SECONDS * rate).round() as usize;
    if x.len() + ((0.02 * rate) as usize) < need { return Err("the sound is shorter than 4 seconds".into()); }
    if let Some(p) = decode_at(kind, x, 0, rate) { return Ok(p); }
    let span = x.len().saturating_sub(need);
    let step = (0.005 * rate).round() as usize;
    let (mut best, mut score) = (0, -1.0);
    for o in (0..=span).step_by(step.max(1)) {
        let s = power(x, o + (0.05 * rate) as usize, o + (0.3 * rate) as usize, kind.preamble(), rate);
        if s > score { score = s; best = o; }
    }
    let ms = (0.001 * rate).round() as usize;
    for d in 0..=30 {
        for o in [best + d * ms, best.wrapping_sub(d * ms)] {
            if o <= span {
                if let Some(p) = decode_at(kind, x, o, rate) { return Ok(p); }
            }
        }
    }
    Err(match kind {
        Kind::Key => "no SINE4 wallet key found in this sound (wrong file, or damaged or compressed)",
        Kind::Address => "no SINE4 address found in this sound",
    }.into())
}

fn write_wav(path: &Path, (l, r): &(Vec<f64>, Vec<f64>)) -> R<()> {
    let n = l.len() as u32;
    let mut b = Vec::with_capacity(44 + 4 * n as usize);
    b.extend_from_slice(b"RIFF"); b.extend((36 + 4 * n).to_le_bytes()); b.extend_from_slice(b"WAVEfmt ");
    b.extend(16u32.to_le_bytes()); b.extend(1u16.to_le_bytes()); b.extend(2u16.to_le_bytes());
    b.extend(RATE.to_le_bytes()); b.extend((RATE * 4).to_le_bytes()); b.extend(4u16.to_le_bytes());
    b.extend(16u16.to_le_bytes()); b.extend_from_slice(b"data"); b.extend((4 * n).to_le_bytes());
    let q = |v: f64| ((v * 32767.0).round().clamp(-32767.0, 32767.0) as i16).to_le_bytes();
    for i in 0..n as usize { b.extend(q(l[i])); b.extend(q(r[i])); }
    let mut f = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)
        .map_err(|e| format!("{}: {e}", path.display()))?;
    f.write_all(&b).and_then(|_| f.sync_all()).map_err(|e| e.to_string())
}

fn read_wav(path: &Path) -> R<(Vec<f64>, u32)> {
    let b = fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if b.len() < 12 || &b[..4] != b"RIFF" || &b[8..12] != b"WAVE" { return Err("not a WAV file".into()); }
    let (mut o, mut fmt) = (12usize, None);
    let u16_at = |i: usize| u16::from_le_bytes([b[i], b[i + 1]]);
    let u32_at = |i: usize| u32::from_le_bytes(b[i..i + 4].try_into().unwrap());
    while o + 8 <= b.len() {
        let (id, size, body) = (&b[o..o + 4], u32_at(o + 4) as usize, o + 8);
        if id == b"fmt " && body + 16 <= b.len() {
            let mut format = u16_at(body);
            if format == 0xfffe && size >= 26 { format = u16_at(body + 24); }
            fmt = Some((format, u16_at(body + 2) as usize, u32_at(body + 4), u16_at(body + 14)));
        } else if id == b"data" {
            let (format, ch, rate, bits) = fmt.ok_or("WAV data before format")?;
            let frame = ch * bits as usize / 8;
            if frame == 0 { return Err("bad WAV format".into()); }
            let end = (body + size).min(b.len());
            let x = b[body..end].chunks_exact(frame).map(|f| match (format, bits) {
                (3, 32) => Ok(f32::from_le_bytes(f[..4].try_into().unwrap()) as f64),
                (1, 16) => Ok(i16::from_le_bytes([f[0], f[1]]) as f64 / 32768.0),
                (1, 24) => Ok((i32::from_le_bytes([0, f[0], f[1], f[2]]) >> 8) as f64 / 8388608.0),
                (1, 32) => Ok(i32::from_le_bytes(f[..4].try_into().unwrap()) as f64 / 2147483648.0),
                _ => Err("unsupported WAV sample format".to_string()),
            }).collect::<R<Vec<_>>>()?;
            return Ok((x, rate));
        }
        o = body + size + (size & 1);
    }
    Err("WAV file has no audio data".into())
}

/// FrostQore owner lock of an ML-DSA-65 public key (qoin-crypto `lock`).
fn address(seed: &[u8; 32]) -> [u8; 32] {
    let (pk, _) = ml_dsa_65::KG::keygen_from_seed(seed);
    let mut h = Sha3_256::new();
    h.update(b"QOIN_LOCK_V2");
    h.update(0x0101u16.to_be_bytes());
    h.update(pk.into_bytes());
    h.finalize().into()
}

fn read_key(path: &Path) -> R<Zeroizing<[u8; 32]>> {
    let (x, rate) = read_wav(path)?;
    Ok(Zeroizing::new(decode(Kind::Key, &x, rate)?))
}

/// The same encrypted file `qoinlocker new` writes: QDEVSK01 || salt16 || nonce24 ||
/// XChaCha20-Poly1305(Argon2id(password), sk, aad=tag). 4096 bytes.
fn export(seed: &[u8; 32], out: &Path, password: &[u8]) -> R<()> {
    if password.len() < 12 { return Err("use a password of 12 or more characters".into()); }
    let (_, sk) = ml_dsa_65::KG::keygen_from_seed(seed);
    let sk = Zeroizing::new(sk.into_bytes().to_vec());
    let mut random = [0u8; 40];
    OsRng.try_fill_bytes(&mut random).map_err(|_| "randomness")?;
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, Params::new(65536, 3, 1, None).unwrap())
        .hash_password_into(password, &random[..16], &mut *key).map_err(|_| "KDF")?;
    let tag = b"QDEVSK01";
    let sealed = XChaCha20Poly1305::new((&*key).into())
        .encrypt((&random[16..]).into(), Payload { msg: &sk, aad: tag }).map_err(|_| "encrypt")?;
    let bytes = [tag.as_slice(), &random, &sealed].concat();
    if bytes.len() != 4096 { return Err("wallet size".into()); }
    let mut f = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(out)
        .map_err(|e| format!("{}: {e}", out.display()))?;
    f.write_all(&bytes).and_then(|_| f.sync_all()).map_err(|e| e.to_string())
}

#[allow(deprecated)]
fn password() -> R<Zeroizing<String>> {
    let p = if std::env::var_os("QDEV_PASSWORD_PIPE").is_some() {
        rpassword::read_password_from_bufread(&mut std::io::stdin().lock())
    } else {
        rpassword::prompt_password("Wallet password for the new file: ")
    };
    Ok(Zeroizing::new(p.map_err(|_| "password input")?))
}

fn run(args: &[String]) -> R<()> {
    let a: Vec<&str> = args.iter().map(String::as_str).collect();
    match a.as_slice() {
        ["new", out] => {
            let mut seed = Zeroizing::new([0u8; 32]);
            OsRng.try_fill_bytes(&mut *seed).map_err(|_| "randomness")?;
            let sound = render(Kind::Key, &seed);
            let left: Vec<f64> = sound.0.iter().map(|v| (v * 32767.0).round().clamp(-32767.0, 32767.0) / 32768.0).collect();
            if decode(Kind::Key, &left, RATE)? != *seed { return Err("the key sound failed its own check".into()); }
            write_wav(Path::new(out), &sound)?;
            println!("{}", hex::encode(address(&seed)));
            eprintln!("Wrote {out}. This sound is your private key: keep it private.");
        }
        ["address", key] => println!("{}", hex::encode(address(&*read_key(Path::new(key))?))),
        ["public", key, out] => {
            let a = address(&*read_key(Path::new(key))?);
            write_wav(Path::new(out), &render(Kind::Address, &a))?;
            println!("{}", hex::encode(a));
        }
        ["read-address", path] => {
            let (x, rate) = read_wav(Path::new(path))?;
            println!("{}", hex::encode(decode(Kind::Address, &x, rate)?));
        }
        ["export", key, out] => {
            let seed = read_key(Path::new(key))?;
            export(&seed, Path::new(out), password()?.as_bytes())?;
            println!("{}", hex::encode(address(&seed)));
        }
        ["vector", seed_hex] => {
            let seed: [u8; 32] = hex::decode(seed_hex).map_err(|_| "hex")?.try_into().map_err(|_| "32 bytes")?;
            println!("{}", hex::encode(address(&seed)));
        }
        _ => return Err(include_str!("main.rs").lines().take_while(|l| l.starts_with("//!")).map(|l| l.trim_start_matches("//!")).collect::<Vec<_>>().join("\n")),
    }
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Err(e) = run(&args) {
        eprintln!("{e}");
        exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn vector_matches_browser() {
        assert_eq!(hex::encode(address(&[7; 32])), "4ee99a65d93cc22aa842df62516cc772c60f4fef01168ee2c615022e71f3fd49");
    }
    #[test]
    fn round_trip_and_offset() {
        let seed = [0xA5u8; 32];
        let (l, _) = render(Kind::Key, &seed);
        assert_eq!(decode(Kind::Key, &l, RATE).unwrap(), seed);
        let mut padded = vec![0.0; 7_777];
        padded.extend(&l);
        padded.extend(vec![0.0; 9_000]);
        assert_eq!(decode(Kind::Key, &padded, RATE).unwrap(), seed);
        assert!(decode(Kind::Address, &l, RATE).is_err());
    }
}
