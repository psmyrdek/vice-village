"""Prepare mono engine loops from martian's CC0 Nissan Skyline recording.

Source: https://freesound.org/people/martian/sounds/194701/
Download: https://cdn.freesound.org/previews/194/194701_84709-hq.mp3
Decode first: ffmpeg -i recording.mp3 -ac 1 -ar 22050 recording.wav
Run: python3 scripts/prepare-car-audio.py recording.wav
Requires numpy. Only the resulting WAV files are needed by the game.
"""
import json
from pathlib import Path
import sys
import wave
import numpy as np

out = Path(__file__).resolve().parents[1] / 'public/audio/skyline'
out.mkdir(parents=True, exist_ok=True)
with wave.open(sys.argv[1]) as source:
    assert source.getnchannels() == 1 and source.getsampwidth() == 2
    rate = source.getframerate()
    recording = np.frombuffer(source.readframes(source.getnframes()), dtype='<i2') / 32768.0

# Sections before the tyre skids. Firing frequency measured from the recording;
# on a four-stroke inline six, RPM = firing Hz * 20. These are estimates, not dyno data.
regions = [('idle', 18.0, 20.5, 49.5), ('low', 7.05, 7.85, 126),
           ('mid', 28.85, 29.5, 181), ('high', 30.35, 30.85, 270)]
manifest = []
for name, start, end, firing in regions:
    signal = recording[round(start * rate):round(end * rate)].copy()
    # Track and flatten the mild RPM sweep in each take, retaining the actual
    # exhaust/valvetrain noise instead of making a pitched acceleration repeat.
    centers = np.arange(0, len(signal), round(rate * .025))
    frequencies = []
    window = round(rate * .16)
    fft_size = 16384
    bins = np.fft.rfftfreq(fft_size, 1 / rate)
    allowed = np.where((bins > firing * .8) & (bins < firing * 1.2))[0]
    for center in centers:
        lo = max(0, min(len(signal) - window, center - window // 2))
        frame = signal[lo:lo + window]
        spectrum = abs(np.fft.rfft(frame * np.hanning(len(frame)), fft_size))
        frequencies.append(bins[allowed[np.argmax(spectrum[allowed])]])
    frequencies = np.array(frequencies)
    frequencies = np.array([np.median(frequencies[max(0, i-2):i+3]) for i in range(len(frequencies))])
    reference = float(np.median(frequencies))
    instantaneous = np.interp(np.arange(len(signal)), centers, frequencies)
    phase = np.cumsum(instantaneous / reference)
    signal = np.interp(np.arange(phase[0], phase[-1]), phase, signal)
    # Remove cabin sub-bass/wind and MP3 hiss without replacing the engine texture.
    spectrum = np.fft.rfft(signal)
    hz = np.fft.rfftfreq(len(signal), 1 / rate)
    spectrum *= (1 - np.exp(-(hz / 38) ** 4)) * np.exp(-(hz / 6500) ** 6)
    # Keep exhaust harmonics and low engine body; suppress the non-harmonic
    # tyre/air hiss captured by the cabin microphone. That hiss otherwise ramps
    # and cuts on every sample wrap, independently of the game's gear changes.
    distance = abs((hz + reference / 2) % reference - reference / 2)
    # The between-harmonic floor is cabin hiss: let it fade from the useful 0.1 near
    # the exhaust body down to near-silence up top, or hiss swells and cuts every loop wrap.
    floor = 0.015 + 0.10 * np.exp(-(hz / 3500) ** 2)
    harmonic = floor + .90 * np.exp(-.5 * (distance / min(14, reference * .14)) ** 2)
    body = np.clip((900 - hz) / 500, 0, 1)
    spectrum *= body + (1 - body) * harmonic
    signal = np.fft.irfft(spectrum, n=len(signal))
    # Overlap the tail into the head; the new wrap follows adjacent source samples.
    overlap = min(round(rate * .07), len(signal) // 5)
    weight = np.linspace(0, 1, overlap)
    seam = signal[-overlap:] * (1 - weight) + signal[:overlap] * weight
    signal = np.concatenate([seam, signal[overlap:-overlap]])
    # Circular RMS levelling removes a repeated acceleration swell without
    # flattening individual combustion pulses or adding a new seam at the wrap.
    # Two passes at ~80 ms flatten the slow swell AND the faster crackle waves
    # that otherwise make the loop audibly breathe and cut on every repeat.
    window = round(rate * .08) | 1
    for _ in range(2):
        padded = np.pad(signal ** 2, window // 2, mode='wrap')
        envelope = np.sqrt(np.convolve(padded, np.ones(window) / window, mode='valid'))
        signal *= np.clip(np.median(envelope) / np.maximum(envelope, 1e-6), .35, 2.8)
    signal -= signal.mean()
    signal *= min(.18 / np.sqrt(np.mean(signal ** 2)), .88 / np.max(abs(signal)))
    path = out / f'{name}.wav'
    with wave.open(str(path), 'wb') as target:
        target.setnchannels(1)
        target.setsampwidth(2)
        target.setframerate(rate)
        target.writeframes((signal * 32767).astype('<i2').tobytes())
    manifest.append({'file': f'{name}.wav', 'rpm': round(reference * 20),
                     'seconds': round(len(signal) / rate, 3)})
    print(name, manifest[-1], 'peak', round(float(np.max(abs(signal))), 3))
(out.parents[2] / 'src/audio/skylineLoops.json').write_text(json.dumps(manifest, indent=2) + '\n')
