// Puts a Wahoo KICKR that is not there behind navigator.bluetooth, so the page goes through the
// real pairing, FTMS parsing and slope control. window.__kickr: { watts, rpm, written, drop(), refuse }.
(() => {
  const k = { watts: 0, rpm: 0, written: [], busy: false, overlaps: 0, refuse: false, opens: 0 };
  class Char extends EventTarget {
    constructor(read, write) { super(); this.read = read; this.write = write; }
    async startNotifications() { if (this.read) this.timer ??= setInterval(() => { if (!gatt.connected) return; this.value = this.read(); this.dispatchEvent(new Event('characteristicvaluechanged')); }, 250); return this; }
    async writeValueWithResponse(v) {
      if (k.busy) { k.overlaps++; throw new DOMException('GATT operation already in progress.', 'NetworkError'); }
      k.busy = true;
      await new Promise((r) => setTimeout(r, 40));
      k.busy = false;
      k.written.push([...v]);
    }
  }
  const bike = () => { const v = new DataView(new ArrayBuffer(8)); v.setUint16(0, 0x44, true); v.setUint16(2, 2500, true); v.setUint16(4, k.rpm * 2, true); v.setInt16(6, k.watts, true); return v; };
  const make = () => ({ 0x1826: { 0x2ad2: new Char(bike), 0x2ad9: new Char(null, true) } });
  let services = make();
  const device = new EventTarget();
  const gatt = {
    connected: false,
    async connect() { k.opens++; await new Promise((r) => setTimeout(r, 300)); if (k.refuse) throw new DOMException('out of range', 'NetworkError'); services = make(); gatt.connected = true; return gatt; },
    disconnect() { gatt.connected = false; },
    async getPrimaryService(id) { const s = services[id]; if (!s) throw new DOMException('no service', 'NotFoundError'); return { getCharacteristic: async (c) => { if (!s[c]) throw new DOMException('no characteristic', 'NotFoundError'); return s[c]; } }; },
  };
  device.name = 'KICKR CORE 5A21';
  device.gatt = gatt;
  k.drop = () => { gatt.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')); };
  k.linked = () => gatt.connected;
  Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { getAvailability: async () => true, requestDevice: async () => { await new Promise((r) => setTimeout(r, 200)); if (k.cancel) throw new DOMException('cancelled', 'NotFoundError'); return device; } } });
  window.__kickr = k;
})();
