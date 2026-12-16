// Adds a heart rate strap that is not there to bluetooth-trainer/scripts/fake-kickr.js (run first).
// window.__strap: { bpm, contact, drop(), refuse, failFirst, opens, off }.
(() => {
  const trainer = navigator.bluetooth;
  const k = { bpm: 142, contact: true, refuse: false, failFirst: false, opens: 0, off: false };
  const c = new EventTarget();
  c.startNotifications = async () => { if (k.failFirst) { k.failFirst = false; throw new DOMException('pairing', 'NetworkError'); } };
  setInterval(() => { if (!gatt.connected || k.off) return; c.value = new DataView(Uint8Array.from([k.contact ? 6 : 4, k.bpm]).buffer); c.dispatchEvent(new Event('characteristicvaluechanged')); }, 500);
  const device = new EventTarget();
  const gatt = { connected: false,
    async connect() { k.opens++; await new Promise((r) => setTimeout(r, 200)); if (k.refuse) throw new DOMException('out of range', 'NetworkError'); gatt.connected = true; return gatt; },
    disconnect() { gatt.connected = false; },
    async getPrimaryService(id) { if (id !== 0x180d) throw new DOMException('no service', 'NotFoundError'); return { getCharacteristic: async () => c }; } };
  device.name = 'HRM-Dual 4411'; device.gatt = gatt;
  k.drop = () => { gatt.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')); };
  Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { getAvailability: async () => true,
    requestDevice: async (o) => o.filters.some((f) => f.services?.includes(0x180d)) ? device : trainer.requestDevice(o) } });
  window.__strap = k;
})();
