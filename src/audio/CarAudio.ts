import loopDefinitions from './skylineLoops.json';

export interface CarAudioState {
  rpm: number;
  throttle: number;
  reversing: boolean;
  shifting: boolean;
  inWater: boolean;
  interior: boolean;
}

const clamp = (n: number, min = 0, max = 1): number => Math.max(min, Math.min(max, n));

/** Recorded Skyline engine with one RPM-driven turbo swell per acceleration pull. */
export class CarAudio {
  private readonly output: GainNode;
  private readonly cabin: BiquadFilterNode;
  private readonly exhaustFilter: BiquadFilterNode;
  private readonly exhaustGain: GainNode;
  private readonly loops: Array<{ source: AudioBufferSourceNode; gain: GainNode; rpm: number }> = [];
  private readonly turboAir: BiquadFilterNode;
  private readonly turboAirGain: GainNode;
  private readonly releaseGain: GainNode;
  private lastTime: number | null = null;
  private wasShifting = false;
  private boost = 0;
  private release = 0;

  constructor(private readonly ctx: AudioContext, destination: AudioNode) {
    this.output = ctx.createGain();
    this.output.gain.value = 0;
    this.cabin = ctx.createBiquadFilter();
    this.cabin.type = 'lowpass';
    this.cabin.Q.value = 0.5;
    // Only the car bus is compressed: radio and environmental sounds retain their mix.
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -10;
    compressor.knee.value = 12;
    compressor.ratio.value = 2;
    compressor.attack.value = 0.015;
    compressor.release.value = 0.18;
    this.cabin.connect(compressor);
    compressor.connect(this.output);
    this.output.connect(destination);

    this.exhaustFilter = ctx.createBiquadFilter();
    this.exhaustFilter.type = 'lowpass';
    this.exhaustFilter.Q.value = 0.65;
    this.exhaustGain = this.gain();
    this.exhaustFilter.connect(this.exhaustGain);
    // Load only bundled, credited recordings. Never fall back to the old oscillator buzz.
    void this.loadLoops().catch(() => {
      if ((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) {
        console.warn('Car audio: could not load bundled engine recordings');
      }
    });

    // Independent offsets prevent correlated noise layers from comb-filtering each other.
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.turboAir = this.noise(buffer, 'bandpass', 2500, 0.65, 1.17);
    this.turboAirGain = this.gain();
    this.turboAir.connect(this.turboAirGain);
    const releaseFilter = this.noise(buffer, 'bandpass', 1900, 0.8, 2.31);
    this.releaseGain = this.gain();
    releaseFilter.connect(this.releaseGain);
  }

  private async loadLoops(): Promise<void> {
    const buffers = await Promise.all(loopDefinitions.map(async (definition) => {
      const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
      const response = await fetch(`${base}audio/skyline/${definition.file}`, { signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error('Engine sample unavailable');
      return this.ctx.decodeAudioData(await response.arrayBuffer());
    }));
    // Publish the bank atomically, starting silent even if the player left during loading.
    const start = this.ctx.currentTime;
    for (let i = 0; i < buffers.length; i++) {
      const source = this.ctx.createBufferSource();
      source.buffer = buffers[i];
      source.loop = true;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      source.connect(gain);
      gain.connect(this.exhaustFilter);
      source.start(start);
      this.loops.push({ source, gain, rpm: loopDefinitions[i].rpm });
    }
  }

  private gain(): GainNode {
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    gain.connect(this.cabin);
    return gain;
  }

  private noise(buffer: AudioBuffer, type: BiquadFilterType, hz: number, q: number, offset: number): BiquadFilterNode {
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = hz;
    filter.Q.value = q;
    source.connect(filter);
    source.start(0, offset);
    return filter;
  }

  /** Clear all transient state on exit, reset, teleport, or floating in water. */
  public silence(): void {
    this.output.gain.setTargetAtTime(0, this.ctx.currentTime, 0.025);
    this.boost = this.release = 0;
    this.wasShifting = false;
    this.lastTime = null;
  }

  public update(state: CarAudioState): void {
    if (state.inWater) {
      this.silence();
      return;
    }
    const now = this.ctx.currentTime;
    const dt = this.lastTime === null ? 0 : clamp(now - this.lastTime, 0, 0.1);
    const fresh = this.lastTime === null;
    this.lastTime = now;
    const rpm = clamp(state.rpm, 750, 8200);
    const rev = clamp((rpm - 950) / 7050);
    const load = state.shifting ? 0 : clamp(state.throttle);
    // Rise once with engine load/RPM, then dump pressure on the clutch's rising
    // edge. No timers, periodic modulation, or speed-driven background hiss.
    const shiftStarted = state.shifting && !this.wasShifting;
    if (!fresh && shiftStarted) {
      this.release = this.boost * 0.4;
      this.boost = 0;
    }
    const boostTarget = !state.reversing ? load * Math.pow(clamp((rpm - 2800) / 5200), 1.4) : 0;
    this.boost += (boostTarget - this.boost) * (1 - Math.exp(-dt / (boostTarget > this.boost ? 0.24 : 0.045)));
    this.release *= Math.exp(-dt / 0.085);
    this.wasShifting = state.shifting;

    const target = (param: AudioParam, value: number, smoothing = 0.055): void => {
      param.setTargetAtTime(value, now, smoothing);
    };
    target(this.output.gain, 1, 0.06);
    target(this.cabin.frequency, state.interior ? 2200 : 7500, 0.15);
    // Blend adjacent recordings in log-RPM space. Both follow the same firing
    // frequency; only nearby samples contribute, keeping the recorded timbre.
    let lower = 0;
    while (lower + 1 < this.loops.length && rpm >= this.loops[lower + 1].rpm) lower++;
    const upper = Math.min(lower + 1, this.loops.length - 1);
    const blend = lower === upper || this.loops.length === 0 ? 0 : clamp(
      Math.log(rpm / this.loops[lower].rpm) / Math.log(this.loops[upper].rpm / this.loops[lower].rpm)
    );
    for (let i = 0; i < this.loops.length; i++) {
      const loop = this.loops[i];
      target(loop.source.playbackRate, clamp(rpm / loop.rpm, 0.5, 2), 0.025);
      const weight = i === lower ? Math.cos(blend * Math.PI / 2) : i === upper ? Math.sin(blend * Math.PI / 2) : 0;
      target(loop.gain.gain, weight, 0.035);
    }
    target(this.exhaustFilter.frequency, 1700 + rev * 2200 + load * 2200);
    target(this.exhaustGain.gain, (0.68 + rev * 0.18 + load * 0.95) * (state.shifting ? 0.55 : 1));
    target(this.turboAir.frequency, 1400 + this.boost * 1400, 0.12);
    target(this.turboAirGain.gain, this.boost * 0.018, state.shifting ? 0.018 : 0.08);
    target(this.releaseGain.gain, this.release * 0.035, 0.012);
  }
}
