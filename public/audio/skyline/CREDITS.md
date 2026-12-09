# Nissan Skyline engine audio

Source: **skyline int drive skids 015.clip.wav** by **martian** (Freesound).

- Recording: https://freesound.org/people/martian/sounds/194701/
- License: **CC0 1.0 Universal**, https://creativecommons.org/publicdomain/zero/1.0/
- Downloaded high-quality MP3: https://cdn.freesound.org/previews/194/194701_84709-hq.mp3
- Retrieved: 2026-12-09.

The author describes recording inside a Nissan Skyline sports car. The source
does not identify the model year or engine configuration; this is not claimed
to be a verified R34 RB26 recording.

The four bundled WAVs are derived from engine sections before the tyre skids:
idle 18–20.5 s, low 7.05–7.85 s, mid 28.85–29.5 s, high 30.35–30.85 s.
Converted to mono 48000 Hz, mild RPM sweeps flattened, sub-bass/hiss filtered,
non-harmonic tyre/air hiss reduced while retaining exhaust harmonics (top
rolloff at ~11 kHz to keep the bite the 22 kHz cut used to remove, off-harmonic
hiss fading to near-silence above ~4 kHz), loop boundaries crossfaded, two-pass
circular RMS levelling removes both the slow swell and the faster crackle waves
that would make a repeat audibly breathe and cut,
DC removed and levels matched. Base RPM values are
estimated from the six-cylinder firing frequency, not measured telemetry.
The game mixes these loops as a character layer under a synthesised
oscillator engine core (`src/audio/CarAudio.ts`), which supplies the
bandwidth and punch the in-cabin source recording never had.

Reproduce with `scripts/prepare-car-audio.py` (instructions in its docstring).
The game serves these files locally; Freesound is not contacted during play.
