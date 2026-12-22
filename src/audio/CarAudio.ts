import { EngineSim, type EngineInput } from './rb26/EngineSim';
import type { EngineMessage } from './rb26/engineWorklet';
import workletUrl from './rb26/engineWorklet.ts?worker&url';

export interface CarAudioState {
  rpm: number;
  throttle: number;
  reversing: boolean;
  shifting: boolean;
  /** Wheels spinning against the rev limiter (a burnout). */
  limiter: boolean;
  inWater: boolean;
  interior: boolean;
  speedKmh: number;
  onRoad: boolean;
  gear: string;
}

const clamp = (n: number, min = 0, max = 1): number => Math.max(min, Math.min(max, n));

/** Above this the engine is on its limiter whatever the wheels do. */
const LIMITER_RPM = 7920;

/**
 * The car the player drives, as heard from the camera. The engine itself is computed sample by
 * sample in `rb26/EngineSim.ts` on the audio thread and arrives as two signals, the tailpipe and
 * the engine bay; this class feeds it the car's state and places both: behind glass from the
 * driver's seat, in the open with a short echo off the street from outside. Tyres, gravel and
 * wind are filtered noise on top. No recordings are used.
 */
export class CarAudio {
  private readonly output: GainNode;
  private readonly cabin: BiquadFilterNode;
  private readonly cabinBox: BiquadFilterNode;
  private readonly exhaust: GainNode;
  private readonly exhaustTone: BiquadFilterNode;
  private readonly bay: GainNode;
  private readonly bayTone: BiquadFilterNode;
  private readonly echo: GainNode;

  // Moving on the ground
  private readonly roadRumbleFilter: BiquadFilterNode;
  private readonly roadRumbleGain: GainNode;
  private readonly roadHissFilter: BiquadFilterNode;
  private readonly roadHissGain: GainNode;
  private readonly windGain: GainNode;
  private readonly noiseBuffer: AudioBuffer;

  private send: (message: EngineMessage) => void;
  private engineOn = false;
  private prevGear = '';

  constructor(private readonly ctx: AudioContext, destination: AudioNode) {
    this.output = this.gain();
    // Only tames peaks: the step from idle to full throttle stays wide on purpose
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -8;
    compressor.knee.value = 8;
    compressor.ratio.value = 2.5;
    compressor.attack.value = 0.008;
    compressor.release.value = 0.25;
    compressor.connect(this.output);
    this.output.connect(destination);

    // Interior: glass and trim take the top off, the cabin booms around 140 Hz
    this.cabin = this.filter('lowpass', 8500, 0.5);
    this.cabinBox = this.filter('peaking', 140, 0.9);
    this.cabin.connect(this.cabinBox);
    this.cabinBox.connect(compressor);

    // ---- Engine: tailpipe and engine bay
    this.exhaust = this.gain();
    this.exhaustTone = this.filter('lowpass', 9000, 0.5);
    this.exhaust.connect(this.exhaustTone);
    this.exhaustTone.connect(this.cabin);
    this.bay = this.gain();
    this.bayTone = this.filter('lowpass', 9000, 0.5);
    this.bay.connect(this.bayTone);
    this.bayTone.connect(this.cabin);
    const street = ctx.createConvolver();
    street.buffer = streetEcho(ctx);
    this.echo = this.gain();
    this.exhaustTone.connect(this.echo);
    this.echo.connect(street);
    street.connect(compressor);

    // The first messages wait here until the audio thread has the engine
    const waiting: EngineMessage[] = [];
    this.send = (m) => {
      if ('set' in m && waiting.length && 'set' in waiting[waiting.length - 1]) waiting.pop();
      waiting.push(m);
    };
    void this.startEngine().then((send) => {
      waiting.forEach(send);
      this.send = send;
    });

    // ---- Road, gravel and wind. 12 s of noise: long enough to have no audible repeat
    this.noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 12, ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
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

  /** Puts the engine on the audio thread and returns how to talk to it. */
  private async startEngine(): Promise<(message: EngineMessage) => void> {
    const { ctx } = this;
    // Missing on plain http (a phone opening the dev server by IP address)
    if (ctx.audioWorklet) {
      try {
        await ctx.audioWorklet.addModule(workletUrl);
        const node = new AudioWorkletNode(ctx, 'rb26', { numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [1, 1] });
        node.connect(this.exhaust, 0);
        node.connect(this.bay, 1);
        return (m) => node.port.postMessage(m);
      } catch (err) {
        // A failed download must not leave the car silent: run the same engine below instead
        console.warn('Car audio: engine worklet unavailable, running on the main thread', err);
      }
    }
    const sim = new EngineSim(ctx.sampleRate);
    const node = ctx.createScriptProcessor(2048, 0, 2);
    node.onaudioprocess = ({ outputBuffer: out }) => sim.render(out.getChannelData(0), out.getChannelData(1));
    const split = ctx.createChannelSplitter(2);
    node.connect(split);
    split.connect(this.exhaust, 0);
    split.connect(this.bay, 1);
    return (m) => {
      if ('set' in m) sim.set(m.set);
      else if ('start' in m) sim.start();
      else sim.pop(m.pop);
    };
  }

  private gain(value = 0): GainNode {
    const gain = this.ctx.createGain();
    gain.gain.value = value;
    return gain;
  }

  private filter(type: BiquadFilterType, hz: number, q: number): BiquadFilterNode {
    const filter = this.ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = hz;
    filter.Q.value = q;
    return filter;
  }

  private noise(type: BiquadFilterType, hz: number, q: number, offset: number): BiquadFilterNode {
    const source = this.ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
    source.loop = true;
    const filter = this.filter(type, hz, q);
    source.connect(filter);
    source.start(0, offset);
    return filter;
  }

  private setEngine(input: EngineInput): void {
    this.engineOn = input.on;
    this.send({ set: input });
  }

  /** Clear all transient state on exit, reset, teleport, or floating in water. */
  public silence(): void {
    this.output.gain.setTargetAtTime(0, this.ctx.currentTime, 0.025);
    this.prevGear = '';
    if (this.engineOn) this.setEngine({ on: false, rpm: 950, throttle: 0, shifting: false, limiter: false });
  }

  /** The driver climbs in and turns the key. */
  public startUp(): void {
    this.send({ start: true });
  }

  public update(state: CarAudioState): void {
    if (state.inWater) {
      this.silence();
      return;
    }
    const now = this.ctx.currentTime;
    const target = (param: AudioParam, value: number, smoothing = 0.055): void => {
      param.setTargetAtTime(value, now, smoothing);
    };
    const inside = state.interior;
    const spd = clamp(state.speedKmh / 200, 0, 1.2);

    // ---- Engine ----
    this.setEngine({
      on: true,
      rpm: state.rpm,
      throttle: clamp(state.throttle),
      shifting: state.shifting,
      limiter: state.limiter || (state.rpm > LIMITER_RPM && !state.reversing),
    });
    // A real downshift bangs once; R and N reset the tracker so reverse-and-go does not
    const gear = /^\d+$/.test(state.gear) ? Number(state.gear) : 0;
    if (gear && gear < Number(this.prevGear) && state.rpm > 2500) {
      this.send({ pop: 0.3 + 0.6 * clamp(state.rpm / 8000) });
    }
    this.prevGear = gear ? state.gear : '';

    target(this.output.gain, 0.92, 0.06);
    target(this.cabin.frequency, inside ? 5200 : 12000, 0.15);
    target(this.cabinBox.gain, inside ? 4 : 0, 0.15);
    // From the seat the tailpipe is behind the boot, and the engine right ahead of the dash
    target(this.exhaust.gain, inside ? 0.5 : 0.62, 0.15);
    target(this.exhaustTone.frequency, inside ? 1500 : 9000, 0.15);
    target(this.bay.gain, inside ? 0.6 : 0.4, 0.15);
    target(this.bayTone.frequency, inside ? 4500 : 9000, 0.15);
    target(this.echo.gain, inside ? 0 : 0.3, 0.15);

    // ---- Road / gravel / wind ----
    // Asphalt: a tyre hiss with some bite. Off-road: the same noise opens into a
    // broadband gravel wash. The cabin filter muffles both behind the glass.
    const surface = state.onRoad ? 1 : 0;
    target(this.roadRumbleFilter.frequency, 110 + spd * 90, 0.1);
    target(this.roadRumbleGain.gain, spd * (0.035 + spd * 0.065) * (state.onRoad ? 1 : 1.45) * (inside ? 0.6 : 1));
    target(this.roadHissFilter.frequency, state.onRoad ? 650 + spd * 550 : 1100, 0.12);
    target(this.roadHissFilter.Q, 1.4 + surface * 2.1, 0.1);
    target(this.roadHissGain.gain, spd * (0.022 + spd * 0.05) * (state.onRoad ? 1 : 1.3) * (inside ? 0.4 : 1));
    target(this.windGain.gain, spd * spd * 0.035 * (inside ? 0.55 : 1));
  }
}

/** Quarter of a second of a village street: a few hard early echoes, then a dull scattered tail. */
function streetEcho(ctx: AudioContext): AudioBuffer {
  const { sampleRate } = ctx;
  const buffer = ctx.createBuffer(2, Math.ceil(sampleRate * 0.26), sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let dull = 0;
    for (let i = 0; i < data.length; i++) {
      const t = i / sampleRate;
      dull += ((Math.random() * 2 - 1) - dull) * 0.35;
      data[i] = t < 0.012 ? 0 : dull * 0.1 * Math.exp(-t / 0.06);
    }
    for (const [ms, level] of ch ? [[14, 0.4], [31, -0.26], [57, 0.15]] : [[11, 0.42], [26, -0.28], [49, 0.17]]) {
      data[Math.round((ms / 1000) * sampleRate)] += level;
    }
  }
  return buffer;
}
