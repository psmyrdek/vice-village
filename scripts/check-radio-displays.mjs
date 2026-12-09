import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import ts from 'typescript';

const bundled = await build({
  entryPoints: ['src/vehicle/NissanSkylineInterior.ts'], bundle: true, write: false,
  format: 'esm', platform: 'node', external: ['three'],
});
const interiorCode = bundled.outputFiles[0].text.replace(/from "three"/g, `from ${JSON.stringify(import.meta.resolve('three'))}`);
const { SkylineInterior } = await import(`data:text/javascript;base64,${Buffer.from(interiorCode).toString('base64')}`);

// Exercise the real faceplate painter with one canvas/texture, without a WebGL context.
let canvases = 0;
const paints = [];
const ctx = new Proxy({}, { get(target, key) {
  if (key in target) return target[key];
  if (key === 'fillRect' || key === 'fillText') return (...args) => paints.push([key, target.fillStyle, ...args]);
  return () => {};
} });
globalThis.document = { createElement(tag) {
  assert.equal(tag, 'canvas'); canvases++;
  return { width: 0, height: 0, getContext: () => ctx };
} };
const interior = Object.assign(Object.create(SkylineInterior.prototype), { radioDisplayKey: '', group: { visible: false } });
const texture = interior.createHeadUnitTexture();
const base = { enabled: true, state: 'live', preset: 1, band: 'FM1', frequency: '106.7', stationName: 'Radio Bielsko', trackLabel: 'Live' };
for (const status of [
  base,
  { ...base, preset: 2, frequency: '93.0' },
  { ...base, preset: 3, frequency: '107.9' },
  { ...base, preset: 4, band: 'FM2', frequency: '97.0' },
  { ...base, preset: 5, band: 'PR4', frequency: 'DAB+' },
  { ...base, preset: 6, band: 'FM2', frequency: '107.6', state: 'connecting' },
  { ...base, state: 'fallback' },
]) {
  paints.length = 0;
  const previousVersion = texture.version;
  interior.setRadioStatus(status);
  assert.equal(interior.headUnitTexture, texture);
  assert.equal(texture.version, previousVersion + 1, 'changed tuner repaints the existing texture');
  assert(paints.some(p => p[0] === 'fillText' && p[2] === `${status.band}  ${status.frequency}`));
  assert(paints.some(p => p[0] === 'fillRect' && p[1] === '#2dd4bf' && p[2] === 12 + (status.preset - 1) * 40));
  const version = texture.version;
  for (let i = 0; i < 1000; i++) interior.setRadioStatus({ ...status, trackLabel: `metadata ${i}` });
  assert.equal(texture.version, version, 'metadata/repeated events do not upload the canvas again');
}
paints.length = 0;
interior.setRadioStatus({ ...base, enabled: false, state: 'off' });
assert(!paints.some(p => p[0] === 'fillText'), 'radio off blanks the LCD');
assert.equal(canvases, 1, 'station switching never allocates another canvas');

// Compile selected production methods without starting the browser game or loading the GLB.
async function methods(path, className, names) {
  const source = await readFile(path, 'utf8');
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const klass = file.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === className);
  const selected = names.map(name => {
    const method = klass.members.find(n => n.name?.getText(file) === name);
    assert(method, `production method ${name} exists`);
    return method.getText(file);
  });
  const code = ts.transpileModule(`export class UnderTest { ${selected.join('\n')} }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  }).outputText;
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).UnderTest;
}
const Nissan = await methods('src/vehicle/NissanSkyline.ts', 'NissanSkyline', ['setRadioStatus', 'setInteriorView']);
const car = Object.assign(Object.create(Nissan.prototype), { interior, interiorViewActive: false, cabinGlassMeshes: [] });
const Game = await methods('src/main.ts', 'ViceVillageGame', ['updateRadioDisplays', 'tuneRadio', 'performAction']);
let hudStatus, toasts = 0, currentStatus = base, selectedIndex;
const game = Object.assign(Object.create(Game.prototype), {
  started: true, activeVehicle: 'car', carModel: car,
  hud: { setRadioStatus(status) { hudStatus = status; }, showToast() { toasts++; } },
  audio: { init() {}, cycleRadio() { return currentStatus; }, selectStation(index) { selectedIndex = index; return currentStatus; }, adjustRadioVolume() { return 50; } },
  isOnBike() { return ['roadbike', 'mtb'].includes(this.activeVehicle); },
});
currentStatus = { ...base, band: 'PR4', frequency: 'DAB+', preset: 5 };
game.performAction('Digit5');
assert.equal(selectedIndex, 4);
assert.equal(hudStatus, currentStatus);
assert(paints.some(p => p[0] === 'fillText' && p[2] === 'PR4  DAB+'));
car.setInteriorView(true);
assert.equal(interior.group.visible, true, 'cockpit can open after tuning outside');
const version = texture.version;
game.performAction('KeyR');
assert.equal(texture.version, version, 'duplicate synchronous status does not upload again');
currentStatus = { ...base, enabled: false, state: 'off' };
game.performAction('KeyR');
assert.equal(hudStatus, currentStatus, 'power state reaches both displays');
for (const mode of ['car', 'roadbike', 'mtb', 'boat', 'foot']) {
  game.activeVehicle = mode;
  const lamp = { on: false, areHeadlightsOn() { return this.on; }, setHeadlights(on) { this.on = on; }, areNavLightsOn() { return this.on; }, setNavLights(on) { this.on = on; } };
  game.carModel = lamp; game.boatModel = lamp; game.getActiveBikeModel = () => lamp;
  game.performAction('KeyL');
  assert.equal(lamp.on, mode !== 'foot', `${mode}: light action remains functional`);
  game.performAction('KeyL');
  assert.equal(lamp.on, false, `${mode}: light action can switch off again`);
}
assert.equal(toasts, 0, 'station/power and light toggles do not emit overlays');
game.performAction('Minus');
assert.equal(toasts, 1, 'unrelated volume feedback remains');
texture.dispose();
console.log('Radio: all presets, FM/DAB+, connecting/fallback/off, tuning outside then cockpit entry, deduplicated texture updates; station/light overlays removed across car/bikes/boat/foot.');
