import {
  CYCLING_POWER,
  CYCLING_POWER_MEASUREMENT,
  FITNESS_MACHINE,
  FITNESS_MACHINE_CONTROL,
  GRADE_MAX,
  GRADE_MIN,
  INDOOR_BIKE_DATA,
  PowerMeasurementParser,
  WAHOO_CONTROL,
  ftmsGrade,
  ftmsRequestControl,
  ftmsStart,
  parseIndoorBikeData,
  wahooGrade,
  wahooSimMode,
  wahooUnlock,
} from './protocol';

// The parts of Web Bluetooth used here (TypeScript's DOM library has none of it)
interface Characteristic extends EventTarget {
  readonly value?: DataView;
  startNotifications(): Promise<unknown>;
  writeValueWithResponse(value: Uint8Array<ArrayBuffer>): Promise<void>;
}
interface Service {
  getCharacteristic(id: number | string): Promise<Characteristic>;
}
interface Server {
  readonly connected: boolean;
  connect(): Promise<Server>;
  disconnect(): void;
  getPrimaryService(id: number): Promise<Service>;
}
interface Device extends EventTarget {
  readonly name?: string;
  readonly gatt?: Server;
}
interface Bluetooth {
  getAvailability?(): Promise<boolean>;
  requestDevice(options: { filters: Array<{ services?: number[]; namePrefix?: string }>; optionalServices: number[] }): Promise<Device>;
}

const bluetooth = (): Bluetooth | undefined => (navigator as unknown as { bluetooth?: Bluetooth }).bluetooth;

/** `lost`: the link dropped and is being made again. */
export type TrainerState = 'idle' | 'choosing' | 'connecting' | 'connected' | 'lost';

/** Rider's weight the physics and the trainer's simulation assume (kg). */
export const RIDER_KG = 75;
/** A trainer reports several times a second; silence this long means nobody is pedalling (ms). */
const STALE_MS = 3000;
const GRADE_EVERY_MS = 700;
const RETRIES_MS = [500, 2000, 4000, 8000];

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The turbo trainer: pairing, live power and cadence, and the road's slope sent back to it. */
export class BluetoothTrainer {
  public state: TrainerState = 'idle';
  public name = '';
  /** What went wrong the last time, for the pairing panel. */
  public error = '';
  /** State, name or error changed. */
  public onChange?: () => void;
  /** Paired and reporting (not after a dropped link came back). */
  public onConnected?: () => void;
  /** The link is gone for good without the rider asking for it. */
  public onLost?: () => void;

  private device: Device | null = null;
  private watts = 0;
  private rpm: number | null = null;
  private heardAt = -Infinity;
  private simulated = false;
  private fitnessPower = false;
  private writeGrade: ((grade: number) => Promise<void>) | null = null;
  private grade = 0;
  private sentGrade = NaN;
  private sentAt = 0;
  private writing = false;
  /** Bumped by every connect and disconnect, so an older attempt still running gives up. */
  private attempt = 0;

  public static get supported(): boolean {
    return bluetooth() !== undefined;
  }

  /** Paired (also while a dropped link is being restored: the rider just stops getting power). */
  public get paired(): boolean {
    return this.state === 'connected' || this.state === 'lost';
  }

  private get fresh(): boolean {
    return this.simulated || (this.state === 'connected' && performance.now() - this.heardAt < STALE_MS);
  }

  public get power(): number {
    return this.fresh ? Math.max(0, Math.min(2500, this.watts)) : 0;
  }

  /** Crank rpm, or null when the trainer does not report it. */
  public get cadence(): number | null {
    return this.fresh ? this.rpm : 0;
  }

  /** Whether the trainer takes the slope of the road. */
  public get controllable(): boolean {
    return this.writeGrade !== null;
  }

  /** Opens the browser's device list and connects to what is picked. Needs a click to run in. */
  public async pair(): Promise<void> {
    const api = bluetooth();
    if (!api || this.state === 'choosing' || this.state === 'connecting') return;
    this.disconnect();
    const attempt = this.attempt;
    this.set('choosing');
    try {
      const device = await api.requestDevice({
        filters: [{ services: [FITNESS_MACHINE] }, { services: [CYCLING_POWER] }, { namePrefix: 'KICKR' }, { namePrefix: 'Wahoo' }],
        optionalServices: [FITNESS_MACHINE, CYCLING_POWER],
      });
      if (attempt !== this.attempt) return;
      this.device = device;
      this.name = device.name ?? 'Trener';
      this.set('connecting');
      device.addEventListener('gattserverdisconnected', this.onDropped);
      await this.open(device, attempt);
      if (attempt !== this.attempt) return;
      this.set('connected');
      this.onConnected?.();
    } catch (err) {
      if (attempt !== this.attempt) return;
      const kind = err instanceof DOMException ? err.name : '';
      const off = (await api.getAvailability?.().catch(() => true)) === false;
      if (attempt !== this.attempt) return;
      this.disconnect();
      if (off) this.set('idle', 'Bluetooth jest wyłączony');
      // Closing the device list is not an error
      else if (kind !== 'NotFoundError') {
        console.warn('Trainer:', err);
        this.set('idle', kind === 'NotAllowedError' || kind === 'SecurityError' ? 'Brak zgody na Bluetooth' : 'Nie udało się połączyć');
      }
    }
  }

  public disconnect(): void {
    this.attempt++;
    const device = this.device;
    const release = this.writeGrade;
    this.device = null;
    this.writeGrade = null;
    this.simulated = false;
    this.fitnessPower = false;
    this.watts = 0;
    this.rpm = null;
    this.heardAt = -Infinity;
    if (device) {
      device.removeEventListener('gattserverdisconnected', this.onDropped);
      // Leave the trainer on the flat, not on the last climb
      const close = (): void => {
        if (this.device !== device) device.gatt?.disconnect();
      };
      if (release && device.gatt?.connected) void Promise.race([release(0), wait(500)]).then(close, close);
      else close();
    }
    if (this.state !== 'idle' || this.error) this.set('idle');
  }

  /** The slope under the wheels (rise over run, + uphill), sent on when it changes. */
  public setGrade(grade: number): void {
    this.grade = Math.max(GRADE_MIN, Math.min(GRADE_MAX, grade));
    const write = this.writeGrade;
    const now = performance.now();
    if (!write || this.writing || this.state !== 'connected' || now - this.sentAt < GRADE_EVERY_MS) return;
    if (Math.abs(this.grade - this.sentGrade) < 0.002) return;
    // One write at a time: Web Bluetooth refuses a second one while the first is under way
    this.writing = true;
    this.sentAt = now;
    const value = this.grade;
    write(value)
      .then(() => { this.sentGrade = value; }, (err: unknown) => console.warn('Trainer slope:', err))
      .finally(() => { this.writing = false; });
  }

  /** Debug API: a trainer that is not there, pedalled at `watts`; null takes it away. */
  public simulate(reading: { watts: number; cadence: number | null } | null): void {
    if (!reading) {
      this.disconnect();
      return;
    }
    const first = !this.simulated;
    if (first) this.disconnect();
    this.simulated = true;
    this.watts = reading.watts;
    this.rpm = reading.cadence;
    if (!first) return;
    this.name = 'KICKR';
    this.set('connected');
    this.onConnected?.();
  }

  private set(state: TrainerState, error = ''): void {
    this.state = state;
    this.error = error;
    this.onChange?.();
  }

  private async open(device: Device, attempt: number): Promise<void> {
    const gatt = device.gatt;
    if (!gatt) throw new Error('no GATT server');
    const server = await gatt.connect();
    const live = (): boolean => attempt === this.attempt && this.device === device;
    const listen = async (c: Characteristic, read: (v: DataView) => void): Promise<void> => {
      c.addEventListener('characteristicvaluechanged', () => {
        if (live() && c.value) read(c.value);
      });
      await c.startNotifications();
    };
    this.writeGrade = null;
    this.sentGrade = NaN;
    this.fitnessPower = false;
    let sources = 0;

    const fitness = await server.getPrimaryService(FITNESS_MACHINE).catch(() => null);
    const bikeData = await fitness?.getCharacteristic(INDOOR_BIKE_DATA).catch(() => null);
    if (bikeData) {
      await listen(bikeData, (v) => {
        const r = parseIndoorBikeData(v);
        if (r.watts !== null) {
          this.fitnessPower = true;
          this.watts = r.watts;
          this.heardAt = performance.now();
        }
        if (r.cadence !== null) this.rpm = r.cadence;
      });
      sources++;
    }
    const power = await server.getPrimaryService(CYCLING_POWER).catch(() => null);
    const measurement = await power?.getCharacteristic(CYCLING_POWER_MEASUREMENT).catch(() => null);
    if (measurement) {
      const parser = new PowerMeasurementParser();
      await listen(measurement, (v) => {
        const r = parser.parse(v, performance.now());
        if (this.fitnessPower) return; // the same trainer, already heard
        this.watts = r.watts ?? 0;
        this.heardAt = performance.now();
        if (r.cadence !== null) this.rpm = r.cadence;
      });
      sources++;
    }
    if (sources === 0) throw new Error('no power data');

    // The slope is a bonus: a trainer that will not be controlled (another app holds it) still rides
    const control = await fitness?.getCharacteristic(FITNESS_MACHINE_CONTROL).catch(() => null);
    const wahoo = control ? null : await power?.getCharacteristic(WAHOO_CONTROL).catch(() => null);
    try {
      if (control) {
        await control.startNotifications(); // the control point answers by indication only
        await control.writeValueWithResponse(ftmsRequestControl());
        await control.writeValueWithResponse(ftmsStart());
        if (live()) this.writeGrade = (g) => control.writeValueWithResponse(ftmsGrade(g));
      } else if (wahoo) {
        await wahoo.writeValueWithResponse(wahooUnlock());
        await wahoo.writeValueWithResponse(wahooSimMode(RIDER_KG));
        if (live()) this.writeGrade = (g) => wahoo.writeValueWithResponse(wahooGrade(g));
      }
    } catch (err) {
      console.warn('Trainer control:', err);
    }
    if (!gatt.connected) throw new Error('link lost');
  }

  private readonly onDropped = (): void => {
    if (this.state === 'connected') void this.restore();
  };

  /** A dropped link: try again for a while before giving the trainer up. */
  private async restore(): Promise<void> {
    const device = this.device;
    if (!device) return;
    const attempt = ++this.attempt;
    this.writeGrade = null;
    this.set('lost');
    for (const ms of RETRIES_MS) {
      await wait(ms);
      if (attempt !== this.attempt) return;
      try {
        await this.open(device, attempt);
        if (attempt === this.attempt) this.set('connected');
        return;
      } catch {
        // still out of reach
      }
    }
    if (attempt !== this.attempt) return;
    this.disconnect();
    this.onLost?.();
  }
}
