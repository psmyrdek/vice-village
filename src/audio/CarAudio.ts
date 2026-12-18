import loopDefinitions from './skylineLoops.json';
import { assetUrl } from '../assetUrl';

export interface CarAudioState {
  rpm: number;
  throttle: number;
  reversing: boolean;
  shifting: boolean;
  inWater: boolean;
  interior: boolean;
  speedKmh: number;
  onRoad: boolean;
  gear: string;
}

const clamp = (n: number, min = 0, max = 1): number => Math.max(min, Math.min(max, n));

/**
 * A 4-stroke inline six fires three times per revolution: engine RPM = firing Hz × 20.
 * Every synth layer is tuned to this frequency so the oscillator stack and the recorded
 * loops beat together as one engine instead of two detuned ones.
 */
const FIRING_DIV = 20;

/**
 * A saw of `harmonicCount` partials. The count keeps the top partials below aliasing at
 * redline, and multi-harmonic waves are used deliberately everywhere: a pure sine at the
 * firing frequency sounds like an organ, a few-partial saw sounds like an engine.
 */
function harmonicWave(ctx: AudioContext, harmonicCount: number): PeriodicWave {
  const imag = new Float32Array(harmonicCount + 1);
  const real = new Float32Array(harmonicCount + 1);
  for (let k = 1; k <= harmonicCount; k++) imag[k] = 1 / k;
  return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
}

/** Soft-clip curve for the exhaust drive stage: adds growl harmonics under throttle. */
function driveCurve(amount: number) {
  const n = 1024;
  const curve = new Float32Array(n);
  const k = Math.tanh(amount);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * amount) / k;
  }
  return curve;
}

/**
 * Arcade hybrid engine. The four recorded Skyline loops (re-derived at 48 kHz, loop-level
 * flattened) are the loudest layer — exhaust character through a normal path and a
 * parallel 230 Hz branch for the real low-end burble. The synthesised parts stay in their
 * lane and never pure-toned: a detuned band-limited saw pair for edge, one 6-partial
 * fundamental and one 3-partial octave-down sub behind lowpasses for chest punch, a
 * throttle-driven soft-clip growl, intake howl, one smooth continuous turbo whoosh,
 * blow-off, downshift backfires, decel crackle, a rev-limiter bounce, tyre/road rumble,
 * gravel and wind.
 */
export class CarAudio {
  private readonly output: GainNode;
  private readonly cabin: BiquadFilterNode;
  private readonly cabinBox: BiquadFilterNode;

  /** Engine layers only: ducks with the rev-limiter bounce. */
  private readonly engineBus: GainNode;

  // Synthesised engine core (band-limited saws only — nothing pure-toned)
  private readonly coreSaws: OscillatorNode[] = [];
  private readonly coreFilter: BiquadFilterNode;
  private readonly coreGain: GainNode;
  private readonly preDrive: GainNode;
  private readonly barkGain: GainNode;
  private readonly glintGain: GainNode;
  private readonly bodyOsc: OscillatorNode;
  private readonly bodyGain: GainNode;
  private readonly subOsc: OscillatorNode;
  private readonly subFilter: BiquadFilterNode;
  private readonly subGain: GainNode;

  // Recorded loop bank: the loudest layer. Normal exhaust + parallel low-end branch.
  private readonly loops: Array<{ source: AudioBufferSourceNode; gain: GainNode; rpm: number }> = [];
  private readonly exhaustFilter: BiquadFilterNode;
  private readonly exhaustGain: GainNode;
  private readonly exhaustBodyFilter: BiquadFilterNode;
  private readonly exhaustBodyGain: GainNode;

  // Forced induction: one continuous whoosh (no whistly narrow band, no fast gating)
  private readonly intake: BiquadFilterNode;
  private readonly intakeGain: GainNode;
  private readonly turboAir: BiquadFilterNode;
  private readonly turboAirGain: GainNode;
  private readonly releaseGain: GainNode;

  // Moving on the ground
  private readonly roadRumbleFilter: BiquadFilterNode;
  private readonly roadRumbleGain: GainNode;
  private readonly roadHissFilter: BiquadFilterNode;
  private readonly roadHissGain: GainNode;
  private readonly windGain: GainNode;

  private readonly noiseBuffer: AudioBuffer;
  private lastTime: number | null = null;
  private wasShifting = false;
  private boost = 0;
  private release = 0;
  private limiterPhase = 0;
  private wasLimiting = false;
  private prevGear = '';
  private crackleCooldown = 0;
  private startUpUntil = 0;

  constructor(private readonly ctx: AudioContext, destination: AudioNode) {
    this.output = ctx.createGain();
    this.output.gain.value = 0;

    // Only the car bus is compressed, to tame peaks; dynamics between idle and
    // full throttle stay wide on purpose — arcade engines are meant to get LOUD.
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -8;
    compressor.knee.value = 8;
    compressor.ratio.value = 2.5;
    compressor.attack.value = 0.008;
    compressor.release.value = 0.25;

    // Interior: muffled glass plus the boxy cabin resonance around 350 Hz.
    this.cabin = ctx.createBiquadFilter();
    this.cabin.type = 'lowpass';
    this.cabin.Q.value = 0.5;
    this.cabinBox = ctx.createBiquadFilter();
    this.cabinBox.type = 'peaking';
    this.cabinBox.frequency.value = 350;
    this.cabinBox.Q.value = 1.1;
    this.cabinBox.gain.value = 0;

    this.cabin.connect(this.cabinBox);
    this.cabinBox.connect(compressor);
    compressor.connect(this.output);
    this.output.connect(destination);

    // 12 s of noise: long enough that no layer develops a perceivable repeat texture.
    this.noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 12, ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

    this.engineBus = this.gain(1);
    this.engineBus.connect(this.cabin);

    // ---- Synthesised engine core -------------------------------------------------
    const shaper = ctx.createWaveShaper();
    shaper.curve = driveCurve(1.7);
    shaper.oversample = '4x';
    this.preDrive = this.gain(1);
    this.coreFilter = ctx.createBiquadFilter();
    this.coreFilter.type = 'lowpass';
    this.coreFilter.Q.value = 0.7;
    this.coreGain = this.gain();
    this.preDrive.connect(shaper);
    shaper.connect(this.coreFilter);
    this.coreFilter.connect(this.coreGain);
    this.coreGain.connect(this.engineBus);

    // Detuned saw pair for width and live-engine roughness; the bark square (2× firing)
    // is the straight-six drone, the glint (3×) only edge at high revs.
    const saw = harmonicWave(ctx, 26);
    const square = harmonicWave(ctx, 12);
    const coreSpecs: Array<{ wave: PeriodicWave; ratio: number; pan: number; detune: number }> = [
      { wave: saw, ratio: 1, pan: -0.2, detune: -9 },
      { wave: saw, ratio: 1, pan: 0.2, detune: 9 },
      { wave: square, ratio: 2, pan: 0.15, detune: -5 },
      { wave: square, ratio: 3, pan: -0.12, detune: 7 },
    ];
    const coreInitialGains = [0.42, 0.42, 0.1, 0.04];
    const coreGains: GainNode[] = [];
    coreSpecs.forEach((spec, i) => {
      const osc = ctx.createOscillator();
      osc.setPeriodicWave(spec.wave);
      osc.frequency.value = (950 / FIRING_DIV) * spec.ratio;
      osc.detune.value = spec.detune;
      const gain = this.gain(coreInitialGains[i]);
      const panner = ctx.createStereoPanner();
      panner.pan.value = spec.pan;
      osc.connect(gain);
      gain.connect(panner);
      panner.connect(this.preDrive);
      osc.start(0);
      this.coreSaws.push(osc);
      coreGains.push(gain);
    });
    this.barkGain = coreGains[2];
    this.glintGain = coreGains[3];

    // Fundament and sub sit BEHIND lowpasses as multi-partial saws: the chest punch of
    // a real inline six (40–250 Hz exhaust energy), with no pure sine tone anyone could
    // hum — pure fundamentals at the firing frequency are what made it sound synthetic.
    this.bodyOsc = ctx.createOscillator();
    this.bodyOsc.setPeriodicWave(harmonicWave(ctx, 6));
    this.bodyOsc.frequency.value = 950 / FIRING_DIV;
    const bodyFilter = ctx.createBiquadFilter();
    bodyFilter.type = 'lowpass';
    bodyFilter.frequency.value = 300;
    this.bodyGain = this.gain();
    this.bodyOsc.connect(bodyFilter);
    bodyFilter.connect(this.bodyGain);
    this.bodyGain.connect(this.engineBus);
    this.bodyOsc.start(0);
    this.subOsc = ctx.createOscillator();
    this.subOsc.setPeriodicWave(harmonicWave(ctx, 3));
    this.subOsc.frequency.value = 950 / FIRING_DIV / 2;
    this.subFilter = ctx.createBiquadFilter();
    this.subFilter.type = 'lowpass';
    this.subFilter.frequency.value = 130;
    this.subGain = this.gain();
    this.subOsc.connect(this.subFilter);
    this.subFilter.connect(this.subGain);
    this.subGain.connect(this.engineBus);
    this.subOsc.start(0);

    // ---- Recorded loops (the loudest layer) ----------------------------------------
    this.exhaustFilter = ctx.createBiquadFilter();
    this.exhaustFilter.type = 'lowpass';
    this.exhaustFilter.Q.value = 0.65;
    this.exhaustGain = this.gain();
    this.exhaustFilter.connect(this.exhaustGain);
    this.exhaustGain.connect(this.engineBus);
    // The recording's own 40–300 Hz burble carries the depth: a parallel low branch
    // re-boosts exactly the band the cabin microphone still had real content in.
    this.exhaustBodyFilter = ctx.createBiquadFilter();
    this.exhaustBodyFilter.type = 'lowpass';
    this.exhaustBodyFilter.frequency.value = 230;
    this.exhaustBodyFilter.Q.value = 0.7;
    this.exhaustBodyGain = this.gain();
    this.exhaustBodyFilter.connect(this.exhaustBodyGain);
    this.exhaustBodyGain.connect(this.engineBus);
    // Load only bundled, credited recordings; the synth layers keep working without them.
    void this.loadLoops().catch(() => {
      if ((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) {
        console.warn('Car audio: could not load bundled engine recordings');
      }
    });

    // ---- Forced induction -----------------------------------------------------------
    this.intake = this.noise('bandpass', 300, 0.9, 0.53);
    this.intakeGain = this.gain();
    this.intake.connect(this.intakeGain);
    this.intakeGain.connect(this.engineBus);
    // One wide, continuous whoosh that breathes with boost — no narrow whistling band.
    this.turboAir = this.noise('bandpass', 2200, 0.9, 1.17);
    this.turboAirGain = this.gain();
    this.turboAir.connect(this.turboAirGain);
    this.turboAirGain.connect(this.cabin);
    const releaseFilter = this.noise('bandpass', 1900, 0.8, 6.31);
    this.releaseGain = this.gain();
    releaseFilter.connect(this.releaseGain);
    this.releaseGain.connect(this.cabin);

    // ---- Road, gravel and wind --------------------------------------------------------
    this.roadRumbleFilter = this.noise('lowpass', 130, 0.7, 3.91);
    this.roadRumbleGain = this.gain();
    this.roadRumbleFilter.connect(this.roadRumbleGain);
    this.roadRumbleGain.connect(this.cabin);
    this.roadHissFilter = this.noise('bandpass', 700, 3.5, 7.73);
    this.roadHissGain = this.gain();
    this.roadHissFilter.connect(this.roadHissGain);
    this.roadHissGain.connect(this.cabin);
    const wind = this.noise('highpass', 750, 0.4, 10.19);
    this.windGain = this.gain();
    wind.connect(this.windGain);
    this.windGain.connect(this.cabin);
  }

  private async loadLoops(): Promise<void> {
    const buffers = await Promise.all(loopDefinitions.map(async (definition) => {
      // AbortSignal.timeout is Safari 16+: without it iOS 15 never got the recordings
      const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(12000) : timeoutSignal(12000);
      const response = await fetch(assetUrl(`audio/skyline/${definition.file}`), { signal });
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
      gain.connect(this.exhaustBodyFilter);
      source.start(start);
      this.loops.push({ source, gain, rpm: loopDefinitions[i].rpm });
    }
  }

  private gain(value = 0): GainNode {
    const gain = this.ctx.createGain();
    gain.gain.value = value;
    return gain;
  }

  private noise(type: BiquadFilterType, hz: number, q: number, offset: number): BiquadFilterNode {
    const source = this.ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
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
    const now = this.ctx.currentTime;
    this.output.gain.setTargetAtTime(0, now, 0.025);
    this.boost = this.release = 0;
    this.wasShifting = false;
    this.wasLimiting = false;
    this.lastTime = null;
    this.prevGear = '';
    this.crackleCooldown = 0;
  }

  /** Ignition: a starter whir into a one-off rev the moment the driver climbs in. */
  public startUp(): void {
    const now = this.ctx.currentTime;
    this.startUpUntil = now + 1.2;

    const starter = this.ctx.createBufferSource();
    starter.buffer = this.noiseBuffer;
    starter.loop = true;
    const starterBand = this.ctx.createBiquadFilter();
    starterBand.type = 'bandpass';
    starterBand.frequency.value = 240;
    starterBand.Q.value = 1.6;
    const starterGain = this.ctx.createGain();
    starterGain.gain.setValueAtTime(0.0001, now);
    starterGain.gain.linearRampToValueAtTime(0.05, now + 0.03);
    starterGain.gain.setValueAtTime(0.05, now + 0.26);
    starterGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.4);
    starter.connect(starterBand);
    starterBand.connect(starterGain);
    starterGain.connect(this.cabin);
    starter.start(now, 0.7);
    starter.stop(now + 0.45);

    // 800 → 2400 → settle to idle, in firing frequencies for the inline six.
    const revs = new Float32Array([40, 80, 120, 90, 56, 47.5]);
    const levels = new Float32Array([0.001, 0.14, 0.26, 0.17, 0.05, 0.001]);
    const revFilter = this.ctx.createBiquadFilter();
    revFilter.type = 'lowpass';
    revFilter.frequency.value = 1500;
    const revGain = this.ctx.createGain();
    revGain.gain.setValueCurveAtTime(levels, now, 1.1);
    revFilter.connect(revGain);
    revGain.connect(this.cabin);
    for (const spec of [
      { wave: harmonicWave(this.ctx, 16), ratio: 1, level: 0.7 },
      { wave: harmonicWave(this.ctx, 3), ratio: 0.5, level: 0.9 },
    ]) {
      const osc = this.ctx.createOscillator();
      osc.setPeriodicWave(spec.wave);
      const g = this.ctx.createGain();
      g.gain.value = spec.level;
      osc.frequency.setValueCurveAtTime(
        new Float32Array(revs.map((f) => f * spec.ratio)),
        now,
        1.1
      );
      osc.connect(g);
      g.connect(revFilter);
      osc.start(now);
      osc.stop(now + 1.15);
    }
  }

  /** Exhaust backfire: filtered noise crack + low thump + a sharp spit of crackle. */
  private pop(intensity: number): void {
    const now = this.ctx.currentTime;
    const len = 0.09 + intensity * 0.05;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const band = this.ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 150 + Math.random() * 120;
    band.Q.value = 1.2;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.5 * intensity, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.001, now + len);
    src.connect(band);
    band.connect(gain);
    gain.connect(this.cabin);
    src.start(now, Math.random() * 10);
    src.stop(now + len + 0.02);

    const thump = this.ctx.createOscillator();
    thump.type = 'triangle';
    thump.frequency.setValueAtTime(70, now);
    thump.frequency.exponentialRampToValueAtTime(34, now + 0.11);
    const thumpGain = this.ctx.createGain();
    thumpGain.gain.setValueAtTime(0.4 * intensity, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    thump.connect(thumpGain);
    thumpGain.connect(this.cabin);
    thump.start(now);
    thump.stop(now + 0.14);

    // The sharp spit of unburnt fuel in the hot exhaust, riding on top of the thump
    const click = this.ctx.createBufferSource();
    click.buffer = this.noiseBuffer;
    click.playbackRate.value = 1.2;
    const clickBand = this.ctx.createBiquadFilter();
    clickBand.type = 'bandpass';
    clickBand.frequency.value = 1800 + Math.random() * 900;
    clickBand.Q.value = 1.6;
    const clickGain = this.ctx.createGain();
    clickGain.gain.setValueAtTime(0.0001, now);
    clickGain.gain.linearRampToValueAtTime(0.3 * intensity, now + 0.002);
    clickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    click.connect(clickBand);
    clickBand.connect(clickGain);
    clickGain.connect(this.cabin);
    click.start(now, Math.random() * 10);
    click.stop(now + 0.07);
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
    const spd = clamp(state.speedKmh / 200, 0, 1.2);
    const firing = rpm / FIRING_DIV;

    // Boost rises with load on the spool-up lag and — crucially — bleeds off slowly,
    // so the turbo whoosh swells and sighs instead of switching on and cutting off.
    const shiftStarted = state.shifting && !this.wasShifting;
    if (!fresh && shiftStarted) {
      this.release = this.boost * 0.5;
      this.boost = 0;
    }
    const boostTarget = !state.reversing ? load * Math.pow(clamp((rpm - 2800) / 5200), 1.4) : 0;
    this.boost += (boostTarget - this.boost) * (1 - Math.exp(-dt / (boostTarget > this.boost ? 0.24 : 0.15)));
    this.release *= Math.exp(-dt / 0.1);
    this.wasShifting = state.shifting;

    // Gear events: a downshift fires a backfire pop, lifting off high in the revs
    // makes the deceleration crackle.
    const gearNum = /^\d+$/.test(state.gear) ? Number(state.gear) : null;
    const prevGearNum = /^\d+$/.test(this.prevGear) ? Number(this.prevGear) : null;
    if (gearNum !== null && prevGearNum !== null && gearNum < prevGearNum) {
      this.pop(0.35 + 0.65 * clamp(rpm / 8000));
    }
    // R and N reset the tracker so no pop follows a reverse-and-go, only real downshifts.
    this.prevGear = gearNum !== null ? state.gear : '';
    this.crackleCooldown -= dt;
    if (
      !state.reversing && !state.shifting && load === 0 && rpm > 4200 &&
      this.crackleCooldown <= 0 && now > this.startUpUntil && Math.random() < dt * 12
    ) {
      this.crackleCooldown = 0.09 + Math.random() * 0.18;
      this.pop(0.1 + 0.14 * rev * Math.random());
    }

    const target = (param: AudioParam, value: number, smoothing = 0.055): void => {
      param.setTargetAtTime(value, now, smoothing);
    };
    target(this.output.gain, 0.92, 0.06);
    target(this.cabin.frequency, state.interior ? 2600 : 8500, 0.15);
    target(this.cabinBox.gain, state.interior ? 3 : -3, 0.15);

    // ---- Synthesised core (support, not lead) ----
    for (let i = 0; i < this.coreSaws.length; i++) {
      target(this.coreSaws[i].frequency, firing * [1, 1, 2, 3][i], 0.02);
    }
    target(this.bodyOsc.frequency, firing, 0.02);
    target(this.subOsc.frequency, firing / 2, 0.02);
    // The drive stage saturates with throttle: a soft burble at idle, a gritty
    // growl at full boost — but far less fizz than a full synth lead needs.
    target(this.preDrive.gain, 1 + load * 1.3, 0.07);
    target(this.coreFilter.frequency, 380 + rev * 2000 + load * 2600, 0.06);
    target(this.coreGain.gain, (0.085 + load * 0.05 + rev * 0.035) * (state.interior ? 0.85 : 1));
    target(this.bodyGain.gain, 0.1 + load * 0.08 + rev * 0.04);
    target(this.subFilter.frequency, 130 + load * 90, 0.08);
    target(this.subGain.gain, 0.06 + load * 0.18 + rev * 0.06, 0.08);
    target(this.barkGain.gain, rev * (0.05 + load * 0.09));
    target(this.glintGain.gain, Math.pow(rev, 1.8) * (0.006 + load * 0.012));

    // Rev limiter bounce: on the pegs, the whole engine stammers. Direct value
    // writes (not automation) so the flutter stays visible at frame rate.
    const limiting = rpm > 7450 && load > 0.45 && !state.shifting && !state.reversing;
    if (limiting) {
      this.limiterPhase += dt * Math.PI * 2 * 24;
      this.engineBus.gain.cancelScheduledValues(now);
      this.engineBus.gain.value = 1 - 0.44 * (0.5 + 0.5 * Math.sin(this.limiterPhase));
    } else if (this.wasLimiting) {
      target(this.engineBus.gain, 1, 0.04);
    }
    this.wasLimiting = limiting;

    // ---- Recorded loops (the lead voice) ----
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
    target(this.exhaustFilter.frequency, 1900 + rev * 2600 + load * 2600);
    target(this.exhaustGain.gain, (0.55 + rev * 0.18 + load * 0.8) * (state.shifting ? 0.55 : 1));
    target(this.exhaustBodyGain.gain, 0.55 + load * 0.5 + rev * 0.25);

    // ---- Forced induction ----
    target(this.intake.frequency, 240 + rev * 480, 0.1);
    target(this.intakeGain.gain, load * (0.03 + rev * 0.04));
    target(this.turboAir.frequency, 1500 + rev * 700 + this.boost * 1200, 0.12);
    target(this.turboAirGain.gain, this.boost * (0.03 + rev * 0.015), 0.1);
    target(this.releaseGain.gain, this.release * 0.06, 0.02);

    // ---- Road / gravel / wind ----
    // Asphalt: a tyre hiss with some bite. Off-road: the same noise opens into a
    // broadband gravel wash. The cabin filter muffles both behind the glass.
    const surface = state.onRoad ? 1 : 0;
    target(this.roadRumbleFilter.frequency, 110 + spd * 90, 0.1);
    target(this.roadRumbleGain.gain, spd * (0.035 + spd * 0.065) * (state.onRoad ? 1 : 1.45) * (state.interior ? 0.6 : 1));
    target(this.roadHissFilter.frequency, state.onRoad ? 650 + spd * 550 : 1100, 0.12);
    target(this.roadHissFilter.Q, 1.4 + surface * 2.1, 0.1);
    target(this.roadHissGain.gain, spd * (0.022 + spd * 0.05) * (state.onRoad ? 1 : 1.3) * (state.interior ? 0.4 : 1));
    target(this.windGain.gain, spd * spd * 0.035 * (state.interior ? 0.55 : 1));
  }
}

function timeoutSignal(ms: number): AbortSignal {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}
