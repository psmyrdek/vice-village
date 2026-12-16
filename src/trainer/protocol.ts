/**
 * The Bluetooth messages as bytes. Heart Rate is the standard profile of straps and watches. A
 * Wahoo trainer speaks one of two: the standard Fitness Machine
 * Service (KICKR models with current firmware) and, on older ones, the Cycling Power Service with
 * Wahoo's own control characteristic in it. No browser API here, so node can check it.
 */

export const FITNESS_MACHINE = 0x1826;
export const INDOOR_BIKE_DATA = 0x2ad2;
export const FITNESS_MACHINE_CONTROL = 0x2ad9;
export const CYCLING_POWER = 0x1818;
export const CYCLING_POWER_MEASUREMENT = 0x2a63;
export const HEART_RATE = 0x180d;
export const HEART_RATE_MEASUREMENT = 0x2a37;
export const WAHOO_CONTROL = 'a026e005-0a7d-4ab3-97fa-f1500f9feb8b';

export interface TrainerReading {
  watts: number | null;
  /** Crank rpm. */
  cadence: number | null;
}

/** FTMS Indoor Bike Data (0x2AD2): fields present by flag, in this fixed order. */
export function parseIndoorBikeData(v: DataView): TrainerReading {
  const flags = v.getUint16(0, true);
  const out: TrainerReading = { watts: null, cadence: null };
  let at = 2;
  if (!(flags & 1)) at += 2; // speed is there when "more data" is NOT set
  if (flags & 2) at += 2; // average speed
  if (flags & 4) {
    if (v.byteLength >= at + 2) out.cadence = v.getUint16(at, true) / 2;
    at += 2;
  }
  if (flags & 8) at += 2; // average cadence
  if (flags & 16) at += 3; // distance
  if (flags & 32) at += 2; // resistance level
  if (flags & 64 && v.byteLength >= at + 2) out.watts = v.getInt16(at, true);
  return out;
}

/** Heart Rate Measurement (0x2A37): bpm, or null while the sensor is off the skin. */
export function parseHeartRate(v: DataView): number | null {
  const flags = v.getUint8(0);
  if ((flags & 6) === 4) return null; // it can tell skin contact, and there is none
  const bpm = flags & 1 ? v.getUint16(1, true) : v.getUint8(1);
  return bpm > 0 && bpm < 255 ? bpm : null;
}

/** Cycling Power Measurement (0x2A63); cadence comes from two crank counts in a row. */
export class PowerMeasurementParser {
  private revs = -1;
  private time = 0;
  private cadence: number | null = null;
  private changedAt = 0;

  public parse(v: DataView, nowMs: number): TrainerReading {
    const flags = v.getUint16(0, true);
    let at = 4;
    if (flags & 1) at += 1; // pedal balance
    if (flags & 4) at += 2; // torque
    if (flags & 16) at += 6; // wheel revolutions
    if (flags & 32 && v.byteLength >= at + 4) {
      const revs = v.getUint16(at, true);
      const time = v.getUint16(at + 2, true); // 1/1024 s
      if (this.revs < 0) this.changedAt = nowMs;
      else {
        const turns = (revs - this.revs) & 0xffff;
        const ticks = (time - this.time) & 0xffff;
        if (turns > 0 && ticks > 0) {
          this.cadence = Math.min(220, (turns * 60 * 1024) / ticks);
          this.changedAt = nowMs;
        } else if (nowMs - this.changedAt > 2500) this.cadence = 0; // the cranks stopped
      }
      this.revs = revs;
      this.time = time;
    }
    return { watts: v.getInt16(2, true), cadence: this.cadence };
  }
}

const bytes = (size: number, fill: (v: DataView) => void): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(new ArrayBuffer(size));
  fill(new DataView(out.buffer));
  return out;
};

const CRR = 0.004;
/** Drag, kg/m. */
const CWA = 0.51;

/** Steepest slope asked of the trainer, as rise over run (a KICKR CORE simulates up to 16 %). */
export const GRADE_MIN = -0.1;
export const GRADE_MAX = 0.16;

/** FTMS control point: ask for control, start, then simulate a slope. */
export const ftmsRequestControl = (): Uint8Array<ArrayBuffer> => bytes(1, (v) => v.setUint8(0, 0x00));
export const ftmsStart = (): Uint8Array<ArrayBuffer> => bytes(1, (v) => v.setUint8(0, 0x07));
export const ftmsGrade = (grade: number): Uint8Array<ArrayBuffer> =>
  bytes(7, (v) => {
    v.setUint8(0, 0x11);
    v.setInt16(1, 0, true); // no wind
    v.setInt16(3, Math.round(grade * 10000), true); // 0.01 %
    v.setUint8(5, Math.round(CRR * 10000));
    v.setUint8(6, Math.round(CWA * 100));
  });

/** Wahoo's own control: unlock, simulation mode for a rider's weight, slope. */
export const wahooUnlock = (): Uint8Array<ArrayBuffer> => Uint8Array.from([0x20, 0xee, 0xfc]) as Uint8Array<ArrayBuffer>;
export const wahooSimMode = (massKg: number): Uint8Array<ArrayBuffer> =>
  bytes(7, (v) => {
    v.setUint8(0, 0x43);
    v.setUint16(1, Math.round(massKg * 100), true);
    v.setUint16(3, Math.round(CRR * 10000), true);
    v.setUint16(5, Math.round(CWA * 1000), true);
  });
export const wahooGrade = (grade: number): Uint8Array<ArrayBuffer> =>
  bytes(3, (v) => {
    v.setUint8(0, 0x46);
    v.setUint16(1, Math.min(65535, Math.round((grade + 1) * 32768)), true);
  });
