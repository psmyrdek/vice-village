import * as THREE from 'three';

/**
 * A lamp that is off costs nothing, and switching it changes no shader.
 *
 * The number of lights is part of every lit program. Hiding the street lamps by day meant that
 * the whole scene changed over to another set of programs at dusk: a freeze of 2.5 s once every
 * game day (measured on the released game), however well the programs were compiled beforehand,
 * since the graphics driver finishes them only when they first draw. The lamps and headlights now
 * always count, at intensity 0 when off, and the shader steps over a light that gives none.
 *
 * Installed once, before the first shader compiles (main.ts).
 */
export function installIdleLights(): void {
  let chunk = THREE.ShaderChunk.lights_fragment_begin;
  for (const kind of ['point', 'spot']) {
    const take = `${kind}Light = ${kind}Lights[ i ];`;
    const shade = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
    const from = chunk.indexOf(take);
    const to = chunk.indexOf(shade, from);
    if (from < 0 || to < 0) {
      console.warn('idleLights: three.js light chunk changed, lights that are off are still computed');
      return;
    }
    chunk =
      chunk.slice(0, from + take.length) +
      `\n\t\tif ( ${kind}Light.color.r + ${kind}Light.color.g + ${kind}Light.color.b > 0.0 ) {` +
      chunk.slice(from + take.length, to + shade.length) +
      '\n\t\t}' +
      chunk.slice(to + shade.length);
  }
  THREE.ShaderChunk.lights_fragment_begin = chunk;
}
