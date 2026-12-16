/**
 * A ride as a Garmin FIT activity file, the format Strava reads power, cadence, height and the
 * map from. `sub_sport` virtual_activity makes it a virtual ride there, which keeps it off the
 * leaderboards of the real roads it follows.
 */

/** One second of a ride. `t`: Unix seconds; `alt`: metres above sea level; `dist`: metres ridden so far. */
export interface RideSample {
  t: number;
  lat: number;
  lon: number;
  alt: number;
  dist: number;
  /** m/s */
  speed: number;
  watts: number;
  /** null: the trainer does not report it. */
  cadence: number | null;
  /** bpm; missing or null: no heart rate sensor, or none heard that second. */
  hr?: number | null;
}

/** Seconds without a sample that count as a stop. */
export const PAUSE_S = 5;

const FIT_EPOCH = 631065600;
// Base types: id and size in bytes
const ENUM = [0x00, 1] as const;
const U8 = [0x02, 1] as const;
const U16 = [0x84, 2] as const;
const S32 = [0x85, 4] as const;
const U32 = [0x86, 4] as const;
const U32Z = [0x8c, 4] as const;
type Field = readonly [number: number, type: readonly [number, number]];

/** Global message number and its fields, by local message type. */
const MESSAGES: ReadonlyArray<{ global: number; fields: readonly Field[] }> = [
  { global: 0, fields: [[0, ENUM], [1, U16], [2, U16], [3, U32Z], [4, U32]] }, // file_id
  { global: 21, fields: [[253, U32], [0, ENUM], [1, ENUM]] }, // event
  { global: 20, fields: [[253, U32], [0, S32], [1, S32], [2, U16], [5, U32], [6, U16], [7, U16], [4, U8], [3, U8]] }, // record
  // lap, then session: start, position, elapsed, timer, distance, sport, sub sport, power, cadence, work, heart rate (average, highest)
  { global: 19, fields: [[254, U16], [253, U32], [0, ENUM], [1, ENUM], [2, U32], [3, S32], [4, S32], [7, U32], [8, U32], [9, U32], [25, ENUM], [39, ENUM], [19, U16], [20, U16], [17, U8], [41, U32], [15, U8], [16, U8]] },
  { global: 18, fields: [[254, U16], [253, U32], [0, ENUM], [1, ENUM], [2, U32], [3, S32], [4, S32], [7, U32], [8, U32], [9, U32], [5, ENUM], [6, ENUM], [20, U16], [21, U16], [18, U8], [48, U32], [16, U8], [17, U8], [25, U16], [26, U16]] },
  { global: 34, fields: [[253, U32], [0, U32], [1, U16], [2, ENUM], [3, ENUM], [4, ENUM], [5, U32]] }, // activity
];
const [FILE_ID, EVENT, RECORD, LAP, SESSION, ACTIVITY] = [0, 1, 2, 3, 4, 5];

const CRC = [0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400];
function crc16(bytes: readonly number[] | Uint8Array): number {
  let crc = 0;
  for (const b of bytes) {
    crc = ((crc >> 4) & 0x0fff) ^ CRC[crc & 15] ^ CRC[b & 15];
    crc = ((crc >> 4) & 0x0fff) ^ CRC[crc & 15] ^ CRC[b >> 4];
  }
  return crc;
}

const semicircles = (deg: number): number => Math.round((deg * 2 ** 31) / 180);

/** `zone`: minutes the rider's clock is ahead of UTC. */
export function encodeFit(samples: readonly RideSample[], zone = 0): Uint8Array<ArrayBuffer> {
  if (samples.length === 0) throw new Error('An empty ride');
  const out: number[] = [];
  const put = (value: number, size: number): void => {
    for (let i = 0; i < size; i++) out.push(Math.floor(value / 2 ** (8 * i)) & 255);
  };
  const defined = new Set<number>();
  const message = (local: number, values: readonly number[]): void => {
    const { global, fields } = MESSAGES[local];
    if (!defined.has(local)) {
      defined.add(local);
      out.push(0x40 | local, 0, 0);
      put(global, 2);
      out.push(fields.length);
      for (const [n, [type, size]] of fields) out.push(n, size, type);
    }
    out.push(local);
    fields.forEach(([, [, size]], i) => put(values[i], size));
  };

  const first = samples[0];
  const last = samples[samples.length - 1];
  const start = first.t - FIT_EPOCH;
  const end = last.t - FIT_EPOCH;
  let timer = 0;
  let joules = 0;
  let peak = 0;
  let turning = 0;
  let turned = 0;
  let fastest = 0;
  let beats = 0;
  let heard = 0;
  let highest = 0;

  message(FILE_ID, [4, 255, 0, first.t, start]); // activity, "development" manufacturer
  message(EVENT, [start, 0, 0]);
  samples.forEach((s, i) => {
    const t = s.t - FIT_EPOCH;
    const gap = i > 0 ? s.t - samples[i - 1].t : 0;
    if (gap > PAUSE_S) {
      message(EVENT, [samples[i - 1].t - FIT_EPOCH, 0, 4]);
      message(EVENT, [t, 0, 0]);
    } else {
      timer += gap;
      joules += s.watts * gap;
    }
    peak = Math.max(peak, s.watts);
    fastest = Math.max(fastest, s.speed);
    if (s.cadence !== null && s.cadence > 0) {
      turning++;
      turned += s.cadence;
    }
    if (s.hr) {
      heard++;
      beats += s.hr;
      highest = Math.max(highest, s.hr);
    }
    message(RECORD, [
      t, semicircles(s.lat), semicircles(s.lon), Math.round((s.alt + 500) * 5), Math.round(s.dist * 100),
      Math.round(s.speed * 1000), Math.round(s.watts), s.cadence === null ? 255 : Math.min(254, Math.round(s.cadence)),
      s.hr || 255,
    ]);
  });
  message(EVENT, [end, 0, 4]);

  const elapsed = (last.t - first.t) * 1000;
  const dist = Math.round((last.dist - first.dist) * 100);
  const average = timer > 0 ? Math.round(joules / timer) : Math.round(first.watts);
  const rpm = turning > 0 ? Math.min(254, Math.round(turned / turning)) : 255;
  const totals = [
    0, end, 9, 1, start, semicircles(first.lat), semicircles(first.lon), elapsed, timer * 1000, dist,
    2, 58, average, Math.round(peak), rpm, Math.round(joules), // cycling, virtual_activity
    heard > 0 ? Math.round(beats / heard) : 255, highest || 255,
  ];
  message(LAP, totals);
  totals[2] = 8;
  message(SESSION, [...totals, 0, 1]);
  message(ACTIVITY, [end, timer * 1000, 1, 0, 26, 1, end + zone * 60]);

  const header = [14, 0x10, 0x54, 0x08, 0, 0, 0, 0, 0x2e, 0x46, 0x49, 0x54]; // ".FIT"
  for (let i = 0; i < 4; i++) header[4 + i] = (out.length >>> (8 * i)) & 255;
  const headCrc = crc16(header);
  const file = new Uint8Array(14 + out.length + 2);
  file.set(header);
  file.set([headCrc & 255, headCrc >> 8], 12);
  file.set(out, 14);
  const crc = crc16(file.subarray(0, 14 + out.length));
  file.set([crc & 255, crc >> 8], 14 + out.length);
  return file;
}
