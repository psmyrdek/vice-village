import type { LinkState } from './BluetoothTrainer';
import { HEART_RATE, HEART_RATE_MEASUREMENT, parseHeartRate } from './protocol';
import { type Device, bluetooth, wait } from './webBluetooth';

/** A sensor reports about once a second; after this long in silence the last value is too old (ms). */
const STALE_MS = 5000;
const RETRY_MS = [500, 2000, 5000, 10000];

/**
 * The rider's heart rate over the standard Bluetooth profile: a chest or arm strap, or a watch or
 * band that shares its heart rate that way. A lost link is tried again until the rider unpairs
 * it: a watch may well stop sharing for a while in the middle of a ride.
 */
export class HeartRateMonitor {
  public state: LinkState = 'idle';
  public name = '';
  public error = '';
  /** State, name or error changed. */
  public onChange?: () => void;

  private device: Device | null = null;
  private value: number | null = null;
  private heardAt = -Infinity;
  private simulated = false;
  /** Bumped by every connect and disconnect, so an older attempt still running gives up. */
  private attempt = 0;

  /** Also while a dropped link is being restored. */
  public get paired(): boolean {
    return this.state === 'connected' || this.state === 'lost';
  }

  /** Beats a minute, or null when nothing is measured right now. */
  public get bpm(): number | null {
    return this.simulated || (this.state === 'connected' && performance.now() - this.heardAt < STALE_MS) ? this.value : null;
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
        // A Fitbit by its name too, in case it leaves the service out of its advertisement
        filters: [{ services: [HEART_RATE] }, { namePrefix: 'Fitbit' }],
        optionalServices: [HEART_RATE],
      });
      if (attempt !== this.attempt) return;
      this.device = device;
      this.name = device.name ?? 'Tętno';
      this.set('connecting');
      device.addEventListener('gattserverdisconnected', this.onDropped);
      // A watch may ask for the system's own pairing first, which fails the first attempt
      await this.open(device).catch(async () => {
        await wait(1500);
        if (attempt === this.attempt) await this.open(device);
      });
      if (attempt === this.attempt) this.set('connected');
    } catch (err) {
      if (attempt !== this.attempt) return;
      const kind = err instanceof DOMException ? err.name : '';
      const picked = this.device !== null;
      const off = (await api.getAvailability?.().catch(() => true)) === false;
      if (attempt !== this.attempt) return;
      this.disconnect();
      if (off) this.set('idle', 'Bluetooth jest wyłączony');
      // Closing the device list is not an error; a device without the service is
      else if (picked || kind !== 'NotFoundError') {
        console.warn('Heart rate:', err);
        this.set('idle', kind === 'NotAllowedError' || kind === 'SecurityError' ? 'Brak zgody na Bluetooth' : 'Nie udało się połączyć');
      }
    }
  }

  public disconnect(): void {
    this.attempt++;
    const device = this.device;
    this.device = null;
    this.simulated = false;
    this.value = null;
    this.heardAt = -Infinity;
    if (device) {
      device.removeEventListener('gattserverdisconnected', this.onDropped);
      device.gatt?.disconnect();
    }
    if (this.state !== 'idle' || this.error) this.set('idle');
  }

  /** Debug API: a sensor that is not there; null takes it away. */
  public simulate(bpm: number | null): void {
    if (bpm === null || !this.simulated) this.disconnect();
    if (bpm === null) return;
    this.value = bpm;
    if (this.simulated) return;
    this.simulated = true;
    this.name = 'HRM';
    this.set('connected');
  }

  private set(state: LinkState, error = ''): void {
    this.state = state;
    this.error = error;
    this.onChange?.();
  }

  private async open(device: Device): Promise<void> {
    const gatt = device.gatt;
    if (!gatt) throw new Error('no GATT server');
    const server = await gatt.connect();
    const service = await server.getPrimaryService(HEART_RATE);
    const measurement = await service.getCharacteristic(HEART_RATE_MEASUREMENT);
    measurement.addEventListener('characteristicvaluechanged', () => {
      if (this.device !== device || !measurement.value) return;
      this.value = parseHeartRate(measurement.value);
      this.heardAt = performance.now();
    });
    await measurement.startNotifications();
    if (!gatt.connected) throw new Error('link lost');
    if (this.device !== device) gatt.disconnect(); // unpaired in the meantime
  }

  private readonly onDropped = (): void => {
    if (this.state === 'connected') void this.restore();
  };

  private async restore(): Promise<void> {
    const device = this.device;
    if (!device) return;
    const attempt = ++this.attempt;
    this.set('lost');
    for (let i = 0; ; i++) {
      await wait(RETRY_MS[Math.min(i, RETRY_MS.length - 1)]);
      if (attempt !== this.attempt) return;
      try {
        await this.open(device);
        if (attempt === this.attempt) this.set('connected');
        return;
      } catch {
        // still out of reach
      }
    }
  }
}
