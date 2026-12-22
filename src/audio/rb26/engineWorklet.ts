import { EngineSim, type EngineInput } from './EngineSim';

/** The engine on the audio thread, so a slow frame never makes it stutter. */
export type EngineMessage = { set: EngineInput } | { start: true } | { pop: number };

// The worklet scope is not in TypeScript's DOM library
declare const sampleRate: number;
declare class AudioWorkletProcessor { readonly port: MessagePort; }
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

registerProcessor('rb26', class extends AudioWorkletProcessor {
  private readonly sim = new EngineSim(sampleRate);

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<EngineMessage>) => {
      if ('set' in data) this.sim.set(data.set);
      else if ('start' in data) this.sim.start();
      else this.sim.pop(data.pop);
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    this.sim.render(outputs[0][0], outputs[1][0]);
    return true;
  }
});
