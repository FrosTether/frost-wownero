# mQoin: listen to the chain, get paid in sound money

mQoin is a SoundCloud-style listener app for FrostQoin (FQN). It is a Wownero-like coin built on Jacob T. Frost's own quantum-safe FrostQore work, not a Wownero fork: RandomX proof of work, like Wownero and Monero, with ML-DSA-65 keys (NIST FIPS 204, FrostQore suite 0x0101) in place of the elliptic-curve keys a quantum computer could break.

Everything here runs on the zero-value FrostQore test chain. Test coins have no value.

| Part | What it does | Where |
| --- | --- | --- |
| Listener app | Plays every block as a 5-minute stereo track. The block hash picks a solfeggio tone and a binaural beat; the screen shows the left ear, the right ear and the difference between them. A block's last 4 seconds are the next block's first 4 (the tangle, 40 Hz beat). | `web/` |
| 4-second wallet | Your wallet is a 4-second sine that stores a 256-bit random ML-DSA-65 seed. A second, shareable 4-second sound carries only your address. | `web/sine4.js`, `tools/sinewallet` |
| Listening rewards | 5 minutes of listening earns π FQN (3.14159265). | `server/listen_server.py` |
| FrostWeaver miner view | Shows a real FrostWeaver round as it runs: noise while Part A writes the wave, resolving while Part B searches with RandomX. The accepted block's own sound plays as your reward. Nothing is shown without a real round. | `web/miner.js`, `/api/miner` |
| Irrational emission | Proposed block reward: 31.337 FQN at block 0, then 31.337 × e^(−n/859,973), halving every 5 years 8 months, with a tail of 1/φ = 0.61803398 FQN. | `docs/EMISSION.md`, `tools/emission.py` |

## Why the sine stores a key instead of being the key

A sound made from a few chosen frequencies is guessable: there are only so many tones and orders, and anyone could try them all. So the wallet starts from 256 random bits from the operating system, and the 4-second sound is a faithful recording of those bits (36 two-tone slots, with a checksum). The key is as hard to guess as any real wallet, and the sound gives it back exactly.

That also means the key sound must stay private. Anyone who gets the file, or a clean recording of it, can spend. Share the address sound instead.

## Try it on your computer

```sh
python3 mqoin/server/listen_server.py
```

Then open http://127.0.0.1:8314. Without a node it plays demo blocks and keeps rewards in a test ledger (`mqoin-data/rewards.jsonl`). See `docs/SETUP.md` to connect a FrostQore test node, the payer wallet and the miner.

## Tests

```sh
node --test mqoin/tests/*.test.mjs
python3 mqoin/tests/test_server.py
python3 mqoin/tools/emission.py --check
cargo test --release --manifest-path mqoin/tools/sinewallet/Cargo.toml
```

The browser (noble post-quantum) and Rust (fips204) code give the same address for the same seed, and each reads the other's wallet sounds.
