// The parts of Web Bluetooth used here (TypeScript's DOM library has none of it)
export interface Characteristic extends EventTarget {
  readonly value?: DataView;
  startNotifications(): Promise<unknown>;
  writeValueWithResponse(value: Uint8Array<ArrayBuffer>): Promise<void>;
}
export interface Service {
  getCharacteristic(id: number | string): Promise<Characteristic>;
}
interface Server {
  readonly connected: boolean;
  connect(): Promise<Server>;
  disconnect(): void;
  getPrimaryService(id: number): Promise<Service>;
}
export interface Device extends EventTarget {
  readonly name?: string;
  readonly gatt?: Server;
}
interface Bluetooth {
  getAvailability?(): Promise<boolean>;
  requestDevice(options: { filters: Array<{ services?: number[]; namePrefix?: string }>; optionalServices: number[] }): Promise<Device>;
}

export const bluetooth = (): Bluetooth | undefined => (navigator as unknown as { bluetooth?: Bluetooth }).bluetooth;

export const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
