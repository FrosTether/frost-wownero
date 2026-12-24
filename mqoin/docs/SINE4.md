# SINE4 v1: a wallet in four seconds of sound

48 kHz, stereo, 16-bit PCM WAV, 192,000 frames (4.000 s).

| Time | Content |
| --- | --- |
| 0.00–0.35 s | Preamble: 741 Hz for a private key, 528 Hz for an address |
| 0.35–0.40 s | Silence |
| 0.40–4.00 s | 36 slots of 0.1 s: 80 ms of two tones (5 ms ramps), 20 ms of silence |

Slot k carries byte k: the high nibble n at 1000 + 100·n Hz and the low nibble n at 3000 + 100·n Hz. Bytes 0–31 are the payload and bytes 32–35 are SHA3-256(domain ‖ payload)[0..4], with domain `MQOIN_SINE4_KEY_V1` or `MQOIN_SINE4_ADDR_V1`. The right channel repeats every tone 40 Hz higher, a 40 Hz binaural beat. Decoders read the left channel, measure each slot with the Goertzel method from +10 ms to +70 ms, and accept the result only if the checksum matches. A decoder that fails at offset 0 searches for the preamble and tries nearby offsets, so extra silence before the sound is fine.

Key payload: a 32-byte ML-DSA-65 seed ξ (FIPS 204 KeyGen_internal). The address is the FrostQore owner lock, SHA3-256("QOIN_LOCK_V2" ‖ 0x0101 ‖ public key), shown as 64 hex digits.

Address payload: those 32 address bytes.

Test vector: seed 32 × 0x07 gives address `4ee99a65d93cc22aa842df62516cc772c60f4fef01168ee2c615022e71f3fd49`.

Lossy formats (MP3, AAC, phone voice memos) can damage the tones. Keep key sounds as WAV. A damaged sound is rejected by the checksum, never misread as another key.
