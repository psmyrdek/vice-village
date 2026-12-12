// Browser storage boundary for deterministic tests of the game trackers.
const memory = new Map();
globalThis.document = {addEventListener() {}};
globalThis.window = {
  addEventListener() {}, setTimeout: () => 1, clearTimeout() {},
  localStorage: {
    getItem: key => memory.get(key) ?? null,
    setItem: (key,text) => memory.set(key,text),
    removeItem: key => memory.delete(key)
  }
};
