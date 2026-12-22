import { CarAudio, type CarAudioState } from './CarAudio';

export interface RadioStatus {
  enabled: boolean;
  trackLabel: string;
  /** Preset button 1-6 the tuner is on. */
  preset: number;
  stationName: string;
  /** What the display shows as the tuned frequency, e.g. "106.7" or "DAB+". */
  frequency: string;
  band: string;
  state: 'off' | 'connecting' | 'live' | 'fallback';
}

interface RadioStation {
  name: string;
  frequency: string;
  band: string;
  /** Tried in order; an .m3u8 entry is HLS. */
  streams: string[];
}

interface RadioTrack {
  title: string;
  artist: string;
  bpm: number;
  bassNotes: number[];
  leadNotes: number[];
  wave: OscillatorType;
}

/**
 * Head-unit presets 1-6. Every stream is HTTPS (an HTTP stream would be blocked on a
 * secure page) and was checked to return audio.
 */
const RADIO_STATIONS: RadioStation[] = [
  {
    name: 'Radio Bielsko',
    frequency: '106.7',
    band: 'FM1',
    streams: [
      'https://stream.rcs.revma.com/062uq3z3kwzuv',
      'https://stream.rcs.revma.com/ssdbsyctnwzuv',
      'https://www.radiobielsko.pl/stream1',
    ],
  },
  {
    name: 'RMF FM',
    frequency: '93.0',
    band: 'FM1',
    streams: ['https://rs6-krk2.rmfstream.pl/RMFFM48', 'https://rs101-krk.rmfstream.pl/RMFFM48'],
  },
  {
    name: 'Radio ZET',
    frequency: '107.9',
    band: 'FM1',
    streams: [
      'https://zt.cdn.eurozet.pl/zet-net.mp3',
      'https://n-4-6.dcs.redcdn.pl/sc/o2/Eurozet/live/audio.livx?audio=5',
    ],
  },
  {
    name: 'Radio Eska',
    frequency: '97.0',
    band: 'FM2',
    streams: ['https://ic1.smcdn.pl/2380-1.mp3', 'https://ic2.smcdn.pl/2380-1.mp3'],
  },
  {
    // Polskie Radio only publishes Czwórka over HTTPS as HLS
    name: 'Czwórka',
    frequency: 'DAB+',
    band: 'PR4',
    streams: ['https://stream14.polskieradio.pl/pr4/pr4.sdp/playlist.m3u8'],
  },
  {
    name: 'Radio eM',
    frequency: '107.6',
    band: 'FM2',
    streams: ['https://stream4.radioem.pl/stream/', 'https://stream3.radioem.pl/stream/'],
  },
];

/** Minimal surface of an hls.js player, loaded on demand for the one HLS station. */
interface HlsPlayer {
  destroy(): void;
}

const RADIO_BIELSKO_FALLBACK_TRACKS: RadioTrack[] = [
  {
    title: 'Beskidzki Zachód (Offline Synth)',
    artist: 'Radio Bielsko 106.7 FM',
    bpm: 118,
    bassNotes: [55, 55, 65.41, 73.42, 82.41, 73.42, 65.41, 55],
    leadNotes: [220, 261.63, 329.63, 293.66, 329.63, 392.0, 329.63, 261.63],
    wave: 'sawtooth',
  },
];

type RadioState =
  | { kind: 'off' }
  | { kind: 'connecting'; streamIndex: number }
  | { kind: 'live'; streamIndex: number }
  | { kind: 'fallback' };

/** Owner of everything currently able to make radio sound; dispose() silences all of it. */
interface RadioSession {
  audio: HTMLAudioElement | null;
  dispose(): void;
}

export class AudioManager {
  public onRadioStatusChange?: (status: RadioStatus) => void;

  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  // The player's inline-six car bus; the simpler motor below is reserved for the boat.
  private carAudio: CarAudio | null = null;
  private carActive = true;
  private engineOsc1: OscillatorNode | null = null;
  private engineOsc2: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineMuted = true;

  // Tire screech synth: a body band that climbs in pitch with the slide plus a top-end squeal
  private screechGain: GainNode | null = null;
  private screechBody: BiquadFilterNode | null = null;
  private screechSqueal: BiquadFilterNode | null = null;

  // Radio Bielsko 106.7 FM (live HTMLAudioElement + offline WebAudio fallback)
  private radioGain: GainNode | null = null;
  private radioState: RadioState = { kind: 'off' };
  private radioSession: RadioSession | null = null;
  private stationIndex = 0;
  private radioVolume = 0.65;

  // Offline fallback synth sequencer
  private trackIndex = 0;
  private stepIndex = 0;
  private radioTimer: number | null = null;

  // Weather: looping rain noise & thunder rumbles
  private noiseBuffer: AudioBuffer | null = null;
  private rainGain: GainNode | null = null;
  private trainGain: GainNode | null = null;
  private trainPan: StereoPannerNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;

  public init(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AudioCtx();
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.45;
    this.masterGain.connect(this.ctx.destination);

    this.setupEngine();
    this.carAudio = new CarAudio(this.ctx, this.masterGain);
    this.setupScreech();
    this.setupRain();

    this.radioGain = this.ctx.createGain();
    this.radioGain.gain.value = this.radioVolume * 0.36;
    this.radioGain.connect(this.masterGain);
  }

  private setupEngine(): void {
    if (!this.ctx || !this.masterGain) return;

    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 260;

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;

    // Simple outboard motor. The Skyline uses its own six-cylinder synthesis bus.
    this.engineOsc1 = this.ctx.createOscillator();
    this.engineOsc1.type = 'sawtooth';
    this.engineOsc1.frequency.value = 52;

    this.engineOsc2 = this.ctx.createOscillator();
    this.engineOsc2.type = 'triangle';
    this.engineOsc2.frequency.value = 104;

    this.engineOsc1.connect(this.engineFilter);
    this.engineOsc2.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.masterGain);

    this.engineOsc1.start();
    this.engineOsc2.start();
  }

  private setupScreech(): void {
    if (!this.ctx || !this.masterGain) return;

    const bufferSize = this.ctx.sampleRate * 1.5;
    const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;

    // Body of the squeal: a rubbery band whose pitch bends up the harder the tyres slide
    const bandpass = this.ctx.createBiquadFilter();
    bandpass.type = 'bandpass';
    bandpass.frequency.value = 900;
    bandpass.Q.value = 5.5;
    this.screechBody = bandpass;

    // The shrill top octave of burning rubber, quieter and always present in the screech
    const squeal = this.ctx.createBiquadFilter();
    squeal.type = 'bandpass';
    squeal.frequency.value = 2650;
    squeal.Q.value = 3.2;
    this.screechSqueal = squeal;
    const squealLevel = this.ctx.createGain();
    squealLevel.gain.value = 0.3;

    this.screechGain = this.ctx.createGain();
    this.screechGain.gain.value = 0;

    noise.connect(bandpass);
    bandpass.connect(this.screechGain);
    noise.connect(squeal);
    squeal.connect(squealLevel);
    squealLevel.connect(this.screechGain);
    this.screechGain.connect(this.masterGain);
    noise.start();
  }

  private setupRain(): void {
    if (!this.ctx || !this.masterGain) return;

    const bufferSize = this.ctx.sampleRate * 2;
    this.noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    noise.loop = true;

    // Hiss band of rain on the roof & asphalt
    const highpass = this.ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 520;

    this.rainFilter = this.ctx.createBiquadFilter();
    this.rainFilter.type = 'lowpass';
    this.rainFilter.frequency.value = 2600;

    this.rainGain = this.ctx.createGain();
    this.rainGain.gain.value = 0;

    noise.connect(highpass);
    highpass.connect(this.rainFilter);
    this.rainFilter.connect(this.rainGain);
    this.rainGain.connect(this.masterGain);
    noise.start();
  }

  /** Rain loop level, 0..1. No-op until init() has run after the user gesture. */
  public setRainIntensity(intensity: number): void {
    if (!this.ctx || !this.rainGain || !this.rainFilter) return;
    const now = this.ctx.currentTime;
    this.rainGain.gain.setTargetAtTime(intensity * 0.2, now, 0.4);
    this.rainFilter.frequency.setTargetAtTime(2400 + intensity * 3400, now, 0.4);
  }

  /** Low rolling thunder, scheduled `delaySec` after the lightning flash. */
  public playThunder(intensity: number, delaySec: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const t0 = this.ctx.currentTime + delaySec;
    // Closer strikes (short delay) are louder and longer
    const level = intensity * (1.1 - Math.min(0.6, delaySec * 0.12));
    const length = 2.6 + Math.random() * 1.6;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    src.playbackRate.value = 0.55;

    const lowpass = this.ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.setValueAtTime(delaySec < 1.5 ? 420 : 220, t0);
    lowpass.frequency.exponentialRampToValueAtTime(90, t0 + length);
    lowpass.Q.value = 0.9;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(0.55 * level, t0 + 0.12);
    gain.gain.exponentialRampToValueAtTime(0.22 * level, t0 + 0.7);
    gain.gain.linearRampToValueAtTime(0.3 * level, t0 + 1.1);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + length);

    src.connect(lowpass);
    lowpass.connect(gain);
    gain.connect(this.masterGain);
    src.start(t0);
    src.stop(t0 + length + 0.05);
  }

  /** Debug (`__vv.listen()`): what the speakers get for the next `seconds`, mono samples. */
  public record(seconds: number): Promise<{ sampleRate: number; samples: Float32Array }> {
    const { ctx, masterGain } = this;
    if (!ctx || !masterGain) return Promise.reject(new Error('No sound yet: audio starts on the first key or tap'));
    return new Promise((resolve) => {
      const samples = new Float32Array(Math.ceil(seconds * ctx.sampleRate));
      const tap = ctx.createScriptProcessor(4096, 1, 1);
      let at = 0;
      tap.onaudioprocess = ({ inputBuffer }) => {
        const block = inputBuffer.getChannelData(0);
        samples.set(block.subarray(0, samples.length - at), at);
        at = Math.min(samples.length, at + block.length);
        if (at < samples.length) return;
        tap.onaudioprocess = null;
        masterGain.disconnect(tap);
        tap.disconnect();
        resolve({ sampleRate: ctx.sampleRate, samples });
      };
      masterGain.connect(tap);
      tap.connect(ctx.destination); // its output stays silent, but it only runs when connected
    });
  }

  public setVehicleMode(mode: 'car' | 'boat' | 'roadbike' | 'mtb' | 'foot'): void {
    const enteredCar = mode === 'car' && !this.carActive;
    this.carActive = mode === 'car';
    this.engineMuted = mode !== 'boat';
    this.resetDriving();
    if (this.engineMuted && this.ctx && this.engineGain) {
      this.engineGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    }
    // Climbing behind the wheel turns the key: starter whir into a rev.
    if (enteredCar) this.carAudio?.startUp();
  }

  public resetDriving(): void {
    this.carAudio?.silence();
    if (this.ctx && this.screechGain) {
      this.screechGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.025);
    }
  }

  /** One strike of the level-crossing bell. `gain` 0..1 scales with distance. */
  public playCrossingBell(gain: number, pan: number): void {
    if (!this.ctx || !this.masterGain || gain <= 0.01) return;
    const now = this.ctx.currentTime;
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    panner.connect(this.masterGain);
    for (const p of [
      { freq: 1180, amp: 0.16, decay: 0.42 },
      { freq: 2710, amp: 0.07, decay: 0.26 },
      { freq: 4350, amp: 0.03, decay: 0.14 },
    ]) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(p.freq, now);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(p.amp * gain, now + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0006, now + p.decay);
      osc.connect(g);
      g.connect(panner);
      osc.start(now);
      osc.stop(now + p.decay + 0.02);
    }
  }

  /** Two-tone horn of an approaching train. */
  public playTrainHorn(gain: number, pan: number): void {
    if (!this.ctx || !this.masterGain || gain <= 0.01) return;
    const now = this.ctx.currentTime;
    const length = 1.5;
    const out = this.ctx.createGain();
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1700;
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    filter.connect(out);
    out.connect(panner);
    panner.connect(this.masterGain);
    const peak = 0.3 * Math.min(1, gain);
    out.gain.setValueAtTime(0.0001, now);
    out.gain.linearRampToValueAtTime(peak, now + 0.06);
    out.gain.setValueAtTime(peak, now + length - 0.25);
    out.gain.linearRampToValueAtTime(0.0001, now + length);
    for (const freq of [311, 370]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now);
      osc.connect(filter);
      osc.start(now);
      osc.stop(now + length + 0.05);
    }
  }

  /** Rolling noise of a passing train, 0..1. Starts its loop on first use. */
  public setTrainRumble(level: number, pan: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    if (!this.trainGain) {
      if (level <= 0) return;
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      noise.loop = true;
      noise.playbackRate.value = 0.6;
      const lowpass = this.ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 520;
      lowpass.Q.value = 0.6;
      this.trainGain = this.ctx.createGain();
      this.trainGain.gain.value = 0;
      this.trainPan = this.ctx.createStereoPanner();
      noise.connect(lowpass);
      lowpass.connect(this.trainGain);
      this.trainGain.connect(this.trainPan);
      this.trainPan.connect(this.masterGain);
      noise.start();
    }
    const now = this.ctx.currentTime;
    this.trainGain.gain.setTargetAtTime(Math.min(1, level) * 0.9, now, 0.15);
    this.trainPan!.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), now, 0.15);
  }

  /**
   * Short rising chime for a newly found place (a four-note fanfare for the last one).
   * Soft sine notes with a faint octave, so it sits over the engine and the radio.
   */
  public playDiscoveryChime(complete: boolean): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime + 0.02;
    const notes = complete ? [523.25, 659.25, 783.99, 1046.5] : [659.25, 830.61, 987.77];
    notes.forEach((freq, i) => {
      const t0 = now + i * 0.11;
      const decay = i === notes.length - 1 ? 1.1 : 0.42;
      for (const [mult, amp] of [[1, 0.16], [2, 0.035]] as const) {
        const osc = this.ctx!.createOscillator();
        const gain = this.ctx!.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq * mult, t0);
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(amp, t0 + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0006, t0 + decay);
        osc.connect(gain);
        gain.connect(this.masterGain!);
        osc.start(t0);
        osc.stop(t0 + decay + 0.03);
      }
    });
  }

  /** Osiągnięcia: the discovery chime's soft sines, as a quick rising arpeggio ending an octave up. */
  public playAchievementChime(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime + 0.02;
    const notes = [783.99, 987.77, 1174.66, 1567.98];
    notes.forEach((freq, i) => {
      const t0 = now + i * 0.075;
      const decay = i === notes.length - 1 ? 1.3 : 0.3;
      for (const [mult, amp] of [[1, 0.14], [2, 0.03]] as const) {
        const osc = this.ctx!.createOscillator();
        const gain = this.ctx!.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq * mult, t0);
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(amp, t0 + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0006, t0 + decay);
        osc.connect(gain);
        gain.connect(this.masterGain!);
        osc.start(t0);
        osc.stop(t0 + decay + 0.03);
      }
    });
  }

  /**
   * Odcinki: a high pip when the clock starts, a rising run of notes at the finish (longer for
   * a new best time), a low falling pair when a run ends without a time.
   */
  public playRunTone(kind: 'start' | 'finish' | 'record' | 'abort' | 'checkpoint' | 'tick'): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime + 0.02;
    const notes =
      kind === 'start' ? [1318.5]
      : kind === 'tick' ? [659.25]
      : kind === 'checkpoint' ? [987.77, 1318.5]
      : kind === 'abort' ? [392, 293.66]
      : kind === 'record' ? [587.33, 739.99, 880, 1174.66]
      : [587.33, 880];
    const type: OscillatorType = kind === 'abort' ? 'triangle' : 'square';
    notes.forEach((freq, i) => {
      const t0 = now + i * (kind === 'abort' ? 0.16 : kind === 'checkpoint' ? 0.06 : 0.1);
      const decay = i === notes.length - 1 ? (kind === 'start' ? 0.35 : kind === 'tick' ? 0.12 : kind === 'checkpoint' ? 0.2 : 0.8) : kind === 'checkpoint' ? 0.08 : 0.18;
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(type === 'square' ? 0.05 : 0.12, t0 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0005, t0 + decay);
      osc.connect(gain);
      gain.connect(this.masterGain!);
      osc.start(t0);
      osc.stop(t0 + decay + 0.03);
    });
  }

  /** Crisp metallic two-tone "dryń-dryń!" bicycle bell sound. */
  public playBikeBell(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const strikeOffsets = [0, 0.135];

    for (const offset of strikeOffsets) {
      const t0 = now + offset;
      // Fundamental bell dome + shimmering inharmonic metallic partials
      const partials: Array<{ freq: number; amp: number; decay: number }> = [
        { freq: 2480, amp: 0.22, decay: 0.48 },
        { freq: 5140, amp: 0.11, decay: 0.32 },
        { freq: 7420, amp: 0.05, decay: 0.18 },
      ];

      for (const p of partials) {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(p.freq, t0);

        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(p.amp, t0 + 0.004);
        gain.gain.exponentialRampToValueAtTime(0.0008, t0 + p.decay);

        osc.connect(gain);
        gain.connect(this.masterGain);
        osc.start(t0);
        osc.stop(t0 + p.decay + 0.02);
      }
    }
  }

  /**
   * Two-tone car horn of another driver. `gain` 0..1 scales with distance, `pan` -1..1 places
   * it left/right of the listener; a long blast is for drivers who have run out of patience.
   */
  public playCarHorn(gain: number, pan: number, pitch: number, long: boolean): void {
    if (!this.ctx || !this.masterGain || gain <= 0.01) return;
    const now = this.ctx.currentTime;

    const out = this.ctx.createGain();
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 2600;
    filter.Q.value = 0.7;
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    filter.connect(out);
    out.connect(panner);
    panner.connect(this.masterGain);

    // Blasts as [start, length]: a long lean on the horn, or a short double tap
    const blasts: Array<[number, number]> = long
      ? [[0, 1.15]]
      : Math.random() < 0.5
        ? [[0, 0.34]]
        : [
            [0, 0.2],
            [0.3, 0.3],
          ];
    const peak = 0.2 * Math.min(1, gain);
    out.gain.setValueAtTime(0.0001, now);
    let end = now;
    for (const [start, length] of blasts) {
      const t0 = now + start;
      out.gain.setValueAtTime(0.0001, t0);
      out.gain.linearRampToValueAtTime(peak, t0 + 0.015);
      out.gain.setValueAtTime(peak, t0 + length - 0.04);
      out.gain.linearRampToValueAtTime(0.0001, t0 + length);
      end = t0 + length;
    }

    // Classic dual-note horn: a low and a high reed a major third apart
    for (const freq of [405 * pitch, 510 * pitch]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now);
      osc.connect(filter);
      osc.start(now);
      osc.stop(end + 0.05);
    }
  }

  public updateDriving(speedKmh: number, throttle: number, skidIntensity: number, rpm?: number, car?: CarAudioState): void {
    if (!this.ctx || !this.engineOsc1 || !this.engineOsc2 || !this.engineFilter || !this.engineGain) {
      return;
    }

    const now = this.ctx.currentTime;
    if (this.carActive && car) this.carAudio?.update(car);
    else this.carAudio?.silence();
    if (this.engineMuted) {
      this.engineGain.gain.setTargetAtTime(0, now, 0.05);
    } else {
      // Pitch follows the real engine speed, so every gear change is heard as the revs drop.
      // Vehicles without an engine model fall back to a speed-based estimate.
      const baseFreq =
        rpm !== undefined
          ? 34 + (rpm / 8000) * 168 + throttle * 8
          : 46 + speedKmh * 0.78 + ((speedKmh % 34) / 34) * 26 + throttle * 16;

      this.engineOsc1.frequency.setTargetAtTime(baseFreq, now, 0.06);
      this.engineOsc2.frequency.setTargetAtTime(baseFreq * 2.01, now, 0.06);
      this.engineFilter.frequency.setTargetAtTime(220 + speedKmh * 6.5 + throttle * 260, now, 0.07);
      this.engineGain.gain.setTargetAtTime(0.065 + throttle * 0.06 + (speedKmh / 180) * 0.04, now, 0.08);
    }

    if (this.screechGain && this.screechBody && this.screechSqueal) {
      const slip = Math.max(0, Math.min(1, skidIntensity));
      // Fast attack, slow fade: a slide that ends still chirps out like real rubber.
      // The band bends ~700 Hz upward as the slide deepens so hard slides squeal,
      // not hiss.
      this.screechGain.gain.setTargetAtTime(slip * 0.145, now, slip > 0.02 ? 0.025 : 0.15);
      if (slip > 0.02) {
        this.screechBody.frequency.setTargetAtTime(760 + slip * 700, now, 0.08);
        this.screechBody.Q.setTargetAtTime(4.5 + slip * 3, now, 0.1);
        this.screechSqueal.frequency.setTargetAtTime(2300 + slip * 900, now, 0.1);
      }
    }
  }

  // Tyres rolling on the MTB trails: filtered noise, created on first use
  private rollGain: GainNode | null = null;
  private rollFilter: BiquadFilterNode | null = null;

  /**
   * Bike tyres on trail ground: `level` 0..1 with speed (0 silences it), a hollow knock on a
   * timber bridge (`wood`), a duller squelch in the wet (`wet` 0..1), crunchy grit in the dry.
   */
  public setTrailRoll(level: number, wood: boolean, wet: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    if (!this.rollGain) {
      if (level <= 0) return;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 600;
      filter.Q.value = 0.7;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      src.start();
      this.rollGain = gain;
      this.rollFilter = filter;
    }
    const now = this.ctx.currentTime;
    const on = level > 0.001;
    this.rollGain.gain.setTargetAtTime(on ? 0.02 + level * 0.08 : 0, now, on ? 0.06 : 0.12);
    if (!this.rollFilter) return;
    const freq = wood ? 170 + level * 110 : wet > 0.35 ? 240 + level * 180 : 480 + level * 950;
    this.rollFilter.frequency.setTargetAtTime(freq, now, 0.1);
    this.rollFilter.Q.setTargetAtTime(wood ? 2.4 : wet > 0.35 ? 1.1 : 0.6, now, 0.1);
  }

  /** Short filtered-noise splash (jumping in, a swim stroke, a hull slapping the water). */
  public playSplash(intensity: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const len = 0.25 + intensity * 0.45;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = 0.7 + Math.random() * 0.3;
    const band = this.ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.setValueAtTime(900 + intensity * 600, now);
    band.frequency.exponentialRampToValueAtTime(320, now + len);
    band.Q.value = 0.8;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.32 * intensity, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + len);
    src.connect(band);
    band.connect(gain);
    gain.connect(this.masterGain);
    src.start(now, Math.random() * 1.5);
    src.stop(now + len + 0.05);
  }

  /** The football match: the referee's whistle (blasts of the given lengths, s). */
  public playWhistle(blasts: readonly number[]): void {
    if (!this.ctx || !this.masterGain) return;
    let t = this.ctx.currentTime + 0.02;
    for (const len of blasts) {
      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.07, t + 0.02);
      env.gain.setValueAtTime(0.07, t + len - 0.04);
      env.gain.linearRampToValueAtTime(0.0001, t + len);
      env.connect(this.masterGain);
      // The pea: a fast warble on two close tones
      const pea = this.ctx.createOscillator();
      const depth = this.ctx.createGain();
      pea.frequency.value = 38;
      depth.gain.value = 130;
      pea.connect(depth);
      for (const freq of [2350, 2790]) {
        const osc = this.ctx.createOscillator();
        osc.frequency.value = freq;
        depth.connect(osc.frequency);
        osc.connect(env);
        osc.start(t);
        osc.stop(t + len);
      }
      pea.start(t);
      pea.stop(t + len);
      t += len + 0.12;
    }
  }

  /** A boot on the ball (`force` 0..1), or the ball on the woodwork. */
  public playKick(force: number, wood = false): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(wood ? 520 : 150 + force * 60, now);
    osc.frequency.exponentialRampToValueAtTime(wood ? 410 : 55, now + (wood ? 0.3 : 0.09));
    const len = wood ? 0.45 : 0.13;
    gain.gain.setValueAtTime(wood ? 0.22 : 0.12 + force * 0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + len);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + len + 0.02);
  }

  /** The people beside the pitch: a roar for a goal (1), an "ooh" for a near miss (about 0.4). */
  public playCrowd(level: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const len = 0.8 + level * 2;
    for (const [freq, q, g] of [[620, 1.6, 1], [1150, 2.2, 0.6]]) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      const band = this.ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.Q.value = q;
      band.frequency.setValueAtTime(freq * 0.8, now);
      band.frequency.linearRampToValueAtTime(freq * 1.15, now + 0.35);
      band.frequency.linearRampToValueAtTime(freq * 0.75, now + len);
      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.2 * level * g, now + 0.2);
      env.gain.exponentialRampToValueAtTime(0.001, now + len);
      src.connect(band);
      band.connect(env);
      env.connect(this.masterGain);
      src.start(now, Math.random());
      src.stop(now + len + 0.05);
    }
  }

  /** Basketball (Rzuty do kosza): a bounce, the ring, the board, the net; `tick` is a marker stopped. */
  public playBall(kind: 'floor' | 'ring' | 'board' | 'net' | 'tick', strength: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || strength < 0.04) return;
    const now = this.ctx.currentTime;
    const env = this.ctx.createGain();
    env.connect(this.masterGain);
    if (kind === 'net') {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const band = this.ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.setValueAtTime(5200, now);
      band.frequency.exponentialRampToValueAtTime(1900, now + 0.2);
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.28, now + 0.03);
      env.gain.exponentialRampToValueAtTime(0.0005, now + 0.24);
      src.connect(band);
      band.connect(env);
      src.start(now, Math.random());
      src.stop(now + 0.26);
      return;
    }
    // Pitch (and its fall), length, loudness of each partial
    const tones: Array<[number, number, number, number]> =
      kind === 'floor' ? [[150, 68, 0.13, 0.4], [420, 200, 0.05, 0.12]]
      : kind === 'ring' ? [[610, 600, 0.3, 0.1], [1470, 1450, 0.2, 0.06], [2630, 2600, 0.12, 0.03]]
      : kind === 'board' ? [[235, 170, 0.12, 0.3], [690, 560, 0.07, 0.1]]
      : [[880, 880, 0.05, 0.07]];
    for (const [f0, f1, len, amp] of tones) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.frequency.setValueAtTime(f0, now);
      osc.frequency.exponentialRampToValueAtTime(f1, now + len);
      g.gain.setValueAtTime(amp * strength, now);
      g.gain.exponentialRampToValueAtTime(0.0005, now + len);
      osc.connect(g);
      g.connect(env);
      osc.start(now);
      osc.stop(now + len + 0.02);
    }
  }

  /** The click of a camera: two short ticks of the shutter. */
  public playShutter(gain: number, pan: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || gain < 0.02) return;
    const now = this.ctx.currentTime;
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    panner.connect(this.masterGain);
    for (const [at, freq] of [[0, 4200], [0.075, 2900]]) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const band = this.ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = freq;
      band.Q.value = 2.2;
      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.3 * Math.min(1, gain), now + at);
      env.gain.exponentialRampToValueAtTime(0.0005, now + at + 0.035);
      src.connect(band);
      band.connect(env);
      env.connect(panner);
      src.start(now + at, Math.random());
      src.stop(now + at + 0.05);
    }
  }

  public playCrash(intensity: number, material: 'building' | 'metal' | 'wood' | 'vehicle' | 'other' = 'other'): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const str = Math.max(0.08, Math.min(1, intensity));

    // Low body thud
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    const startFreq = material === 'building' ? 105 : material === 'metal' ? 155 : 125;
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.24);
    gain.gain.setValueAtTime(0.36 * str, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.27);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.28);

    // Filtered noise burst for crumble / crunch
    const dur = material === 'building' ? 0.34 : 0.2;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.35));
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const flt = this.ctx.createBiquadFilter();
    flt.type = material === 'metal' ? 'bandpass' : 'lowpass';
    flt.frequency.setValueAtTime(material === 'building' ? 680 : material === 'metal' ? 1900 : 1050, now);
    flt.Q.value = material === 'metal' ? 2.5 : 0.9;
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime((material === 'building' ? 0.28 : 0.2) * str, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(flt);
    flt.connect(nGain);
    nGain.connect(this.masterGain);
    src.start(now);
    src.stop(now + dur + 0.02);
  }

  /** Crisp metallic clang / plastic pop when knocking down a pole, sign, lamp or delineator. */
  public playBreakableHit(kind: 'delineator' | 'sign' | 'townSign' | 'lamp', intensity: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const str = Math.max(0.18, Math.min(1, intensity));

    if (kind === 'delineator') {
      // Short plastic hollow pop
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(290, now);
      osc.frequency.exponentialRampToValueAtTime(95, now + 0.08);
      gain.gain.setValueAtTime(0.16 * str, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.1);
      return;
    }

    // Metallic pole / sign clang: two inharmonic partials + brief thump
    const baseFreq = kind === 'lamp' ? 240 : kind === 'townSign' ? 320 : 410;
    const decay = kind === 'lamp' ? 0.42 : 0.28;
    for (const ratio of [1, 2.38]) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(baseFreq * ratio, now);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * ratio * 0.86, now + decay);
      gain.gain.setValueAtTime((ratio === 1 ? 0.22 : 0.11) * str, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + decay);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + decay + 0.02);
    }

    // Low impact punch for heavier poles
    const thud = this.ctx.createOscillator();
    const tGain = this.ctx.createGain();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(kind === 'lamp' ? 115 : 145, now);
    thud.frequency.exponentialRampToValueAtTime(38, now + 0.14);
    tGain.gain.setValueAtTime((kind === 'lamp' ? 0.3 : 0.18) * str, now);
    tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    thud.connect(tGain);
    tGain.connect(this.masterGain);
    thud.start(now);
    thud.stop(now + 0.16);
  }

  // -------------------------------------------------------------------------------------
  // Radio state machine
  //
  //   off ──tune──▶ connecting ──playing──▶ live
  //                    │  ▲                   │
  //            failure │  └── next stream ────┤ failure (error / ended / stalled)
  //                    ▼                      ▼
  //                 fallback ◀── no streams left
  //
  //   any state ──tune(other preset)──▶ connecting        any state ──power off──▶ off
  //
  // Exactly one RadioSession exists at a time and it owns everything that can make sound
  // (its own <audio> element, the hls.js player, the synth timer). Every transition goes
  // through enterRadioState(), which disposes the current session before creating the next,
  // so two stations can never be audible together.
  // -------------------------------------------------------------------------------------

  public cycleRadio(): RadioStatus {
    this.init();
    if (this.radioState.kind === 'off') {
      this.enterRadioState({ kind: 'connecting', streamIndex: 0 });
    } else {
      this.enterRadioState({ kind: 'off' });
    }
    return this.getRadioStatus();
  }

  /** Tune to preset 0-5 and start playing it (also switches the radio on). */
  public selectStation(index: number): RadioStatus {
    this.init();
    if (index < 0 || index >= RADIO_STATIONS.length) return this.getRadioStatus();
    if (index === this.stationIndex && this.radioState.kind !== 'off') return this.getRadioStatus();
    this.stationIndex = index;
    this.enterRadioState({ kind: 'connecting', streamIndex: 0 });
    return this.getRadioStatus();
  }

  public turnOnRadio(): RadioStatus {
    this.init();
    if (this.radioState.kind === 'off') {
      this.enterRadioState({ kind: 'connecting', streamIndex: 0 });
    }
    return this.getRadioStatus();
  }

  public turnOffRadio(): RadioStatus {
    this.enterRadioState({ kind: 'off' });
    return this.getRadioStatus();
  }

  /** Everything quiet, at once: the game has stopped (crash dialog), so nothing drives the sound any more. */
  public silence(): () => void {
    const radio = this.radioSession?.audio;
    const playing = radio && !radio.paused;
    const running = this.ctx?.state === 'running';
    radio?.pause();
    void this.ctx?.suspend().catch(() => undefined);
    return () => {
      if (running) void this.ctx?.resume().catch(() => undefined);
      if (playing && this.radioSession?.audio === radio) void radio.play().catch(() => undefined);
    };
  }

  public adjustRadioVolume(delta: number): number {
    this.radioVolume = Math.max(0, Math.min(1, Math.round((this.radioVolume + delta) * 20) / 20));
    if (this.radioSession?.audio) {
      this.radioSession.audio.volume = this.radioVolume;
    }
    if (this.radioGain && this.ctx) {
      this.radioGain.gain.setTargetAtTime(this.radioVolume * 0.36, this.ctx.currentTime, 0.04);
    }
    return Math.round(this.radioVolume * 100);
  }

  public getRadioStatus(): RadioStatus {
    const station = RADIO_STATIONS[this.stationIndex];
    const kind = this.radioState.kind;
    const base = {
      preset: this.stationIndex + 1,
      stationName: station.name,
      frequency: station.frequency,
      band: station.band,
      state: kind,
      enabled: kind !== 'off',
    };
    const tuned = station.frequency === 'DAB+' ? station.name : `${station.name} ${station.frequency} FM`;
    switch (kind) {
      case 'off':
        return { ...base, trackLabel: 'Radio wyłączone (R)' };
      case 'connecting':
        return { ...base, trackLabel: `Łączenie z ${tuned}...` };
      case 'live':
        return { ...base, trackLabel: `🔴 NA ŻYWO • ${tuned}` };
      case 'fallback': {
        const t = RADIO_BIELSKO_FALLBACK_TRACKS[this.trackIndex];
        return { ...base, trackLabel: `♫ Brak sygnału ${station.name} — ${t.title}` };
      }
    }
  }

  private emitRadioStatus(status: RadioStatus = this.getRadioStatus()): void {
    this.onRadioStatusChange?.(status);
  }

  /** The only place the radio changes state: tear down whatever is playing, then start the next. */
  private enterRadioState(next: RadioState): void {
    this.radioSession?.dispose();
    this.radioSession = null;
    this.radioState = next;

    if (next.kind === 'connecting') {
      this.radioSession = this.openStreamSession(next.streamIndex);
    } else if (next.kind === 'fallback') {
      this.radioSession = this.openFallbackSession();
    }
    this.emitRadioStatus();
  }

  /** One attempt at one stream URL of the tuned station, on its own <audio> element. */
  private openStreamSession(streamIndex: number): RadioSession {
    const streams = RADIO_STATIONS[this.stationIndex].streams;
    const url = streams[streamIndex];

    // IMPORTANT: Do NOT set crossOrigin or connect to WebAudio MediaElementSource.
    // Icecast/Revma radio servers generally omit CORS headers, and routing through
    // WebAudio would silence the live stream.
    const audio = new Audio();
    audio.preload = 'none';
    audio.volume = this.radioVolume;

    let disposed = false;
    let hls: HlsPlayer | null = null;
    let connectTimer: number | null = null;
    let stallTimer: number | null = null;

    // Events from a session that is no longer the current one are ignored
    const isCurrent = (): boolean => !disposed && this.radioSession === session;

    const onPlaying = (): void => {
      if (!isCurrent()) return;
      if (connectTimer !== null) window.clearTimeout(connectTimer);
      if (stallTimer !== null) window.clearTimeout(stallTimer);
      connectTimer = stallTimer = null;
      if (this.radioState.kind === 'connecting') {
        // connecting -> live keeps the same session (it is the thing that is playing)
        this.radioState = { kind: 'live', streamIndex };
        this.emitRadioStatus();
      }
    };

    const onFailure = (): void => {
      if (!isCurrent()) return;
      if (streamIndex + 1 < streams.length) {
        this.enterRadioState({ kind: 'connecting', streamIndex: streamIndex + 1 });
      } else {
        // Every URL failed (e.g. offline): built-in synth radio
        this.enterRadioState({ kind: 'fallback' });
      }
    };

    const onStalled = (): void => {
      if (!isCurrent() || stallTimer !== null) return;
      stallTimer = window.setTimeout(() => {
        stallTimer = null;
        if (isCurrent() && (audio.paused || audio.readyState < 3)) onFailure();
      }, 6000);
    };

    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('error', onFailure);
    audio.addEventListener('ended', onFailure);
    audio.addEventListener('stalled', onStalled);

    const session: RadioSession = {
      audio,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        if (connectTimer !== null) window.clearTimeout(connectTimer);
        if (stallTimer !== null) window.clearTimeout(stallTimer);
        audio.removeEventListener('playing', onPlaying);
        audio.removeEventListener('error', onFailure);
        audio.removeEventListener('ended', onFailure);
        audio.removeEventListener('stalled', onStalled);
        hls?.destroy();
        hls = null;
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      },
    };

    // Give up on a stream that hangs during buffering / handshake
    connectTimer = window.setTimeout(() => {
      connectTimer = null;
      if (isCurrent() && this.radioState.kind === 'connecting') onFailure();
    }, 10000);

    const play = (): void => {
      audio.play().catch((err: unknown) => {
        // AbortError is the normal result of this session being disposed mid-connect
        if (err instanceof DOMException && err.name === 'AbortError') return;
        onFailure();
      });
    };

    const playNative = (): void => {
      audio.src = url;
      audio.load();
      play();
    };

    if (/\.m3u8($|\?)/.test(url)) {
      // HLS goes through hls.js (fetched only now) wherever it can run. The browser's own HLS
      // player is the fallback only: Chrome's sends Range requests that this server answers
      // with a gzip body it then fails to decode.
      void import('hls.js')
        .then(({ default: Hls }) => {
          if (disposed) return; // tuned away while the library was loading
          if (!Hls.isSupported()) {
            if (audio.canPlayType('application/vnd.apple.mpegurl')) playNative();
            else onFailure();
            return;
          }
          const player = new Hls();
          hls = player;
          player.on(Hls.Events.ERROR, (_event, data) => {
            if (data.fatal) onFailure();
          });
          player.loadSource(url);
          player.attachMedia(audio);
          play();
        })
        .catch(onFailure);
    } else {
      playNative();
    }

    return session;
  }

  /** Offline synth radio, used when no stream of the tuned station can be reached. */
  private openFallbackSession(): RadioSession {
    this.trackIndex = 0;
    this.playRadioJingle();
    this.startRadioLoop();
    return { audio: null, dispose: () => this.stopRadioLoop() };
  }

  private playRadioJingle(): void {
    if (!this.ctx || !this.radioGain) return;
    // Short cheerful 4-note Radio Bielsko 106.7 FM chime
    const notes = [523.25, 659.25, 783.99, 1046.5];
    const now = this.ctx.currentTime;
    notes.forEach((freq, i) => {
      if (!this.ctx || !this.radioGain) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.085);
      gain.gain.setValueAtTime(0.001, now + i * 0.085);
      gain.gain.linearRampToValueAtTime(0.24, now + i * 0.085 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.085 + 0.24);
      osc.connect(gain);
      gain.connect(this.radioGain);
      osc.start(now + i * 0.085);
      osc.stop(now + i * 0.085 + 0.26);
    });
  }

  private startRadioLoop(): void {
    this.stopRadioLoop();
    const track = RADIO_BIELSKO_FALLBACK_TRACKS[this.trackIndex];
    const stepMs = (60 / track.bpm / 2) * 1000;
    this.stepIndex = 0;

    this.radioTimer = window.setInterval(() => {
      if (!this.ctx || !this.radioGain) return;
      const now = this.ctx.currentTime;
      const idx = this.stepIndex % track.bassNotes.length;

      // Kick drum on even beats
      if (this.stepIndex % 2 === 0) {
        const kick = this.ctx.createOscillator();
        const kGain = this.ctx.createGain();
        kick.type = 'sine';
        kick.frequency.setValueAtTime(118, now);
        kick.frequency.exponentialRampToValueAtTime(42, now + 0.11);
        kGain.gain.setValueAtTime(0.32, now);
        kGain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
        kick.connect(kGain);
        kGain.connect(this.radioGain);
        kick.start(now);
        kick.stop(now + 0.14);
      }

      // Synth bass
      const bass = this.ctx.createOscillator();
      const bFilter = this.ctx.createBiquadFilter();
      const bGain = this.ctx.createGain();
      bass.type = 'sawtooth';
      bass.frequency.setValueAtTime(track.bassNotes[idx], now);
      bFilter.type = 'lowpass';
      bFilter.frequency.value = 340;
      bGain.gain.setValueAtTime(0.18, now);
      bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      bass.connect(bFilter);
      bFilter.connect(bGain);
      bGain.connect(this.radioGain);
      bass.start(now);
      bass.stop(now + 0.24);

      // Melodic synth lead
      if (this.stepIndex % 2 === 1 || this.stepIndex % 4 === 0) {
        const lead = this.ctx.createOscillator();
        const lFilter = this.ctx.createBiquadFilter();
        const lGain = this.ctx.createGain();
        lead.type = track.wave;
        lead.frequency.setValueAtTime(track.leadNotes[idx], now);
        lFilter.type = 'lowpass';
        lFilter.frequency.value = 1400;
        lGain.gain.setValueAtTime(0.09, now);
        lGain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
        lead.connect(lFilter);
        lFilter.connect(lGain);
        lGain.connect(this.radioGain);
        lead.start(now);
        lead.stop(now + 0.28);
      }

      this.stepIndex++;
    }, stepMs);
  }

  private stopRadioLoop(): void {
    if (this.radioTimer !== null) {
      window.clearInterval(this.radioTimer);
      this.radioTimer = null;
    }
  }
}
