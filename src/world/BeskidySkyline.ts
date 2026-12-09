import * as THREE from 'three';
import skylineData from './beskidySkyline.json';

export interface BeskidySkylineResult {
  group: THREE.Group;
  update: (
    elapsedTime: number,
    dayFactor: number,
    skyColor: THREE.Color,
    anchorPos?: THREE.Vector3
  ) => void;
  setWeatherFog: (fogCover: number, fogColor: THREE.Color) => void;
}

interface RingStyle {
  baseColor: number;
  midColor: number;
  crestColor: number;
  clearingColor?: number;
  slopeSpread: number;
  baseY: number;
  renderOrder: number;
  hazeDay: number;
  hazeNight: number;
  seedOffset: number;
  /**
   * Foot haze, in metres above the camera at the ring's distance: at or below `footHazeLo` the
   * slope is pure fog colour, above `footHazeHi` it shows its own colour.
   */
  footHazeLo: number;
  footHazeHi: number;
}

const RING_STYLES: Record<'near' | 'mid' | 'far', RingStyle> = {
  near: {
    baseColor: 0x1e3f27,
    midColor: 0x24492d,
    crestColor: 0x365e38,
    clearingColor: 0x4b743f, // subtle grassy clearings (polany)
    slopeSpread: 55,
    baseY: -28,
    renderOrder: -10,
    hazeDay: 0.08,
    hazeNight: 0.25,
    seedOffset: 11.3,
    footHazeLo: 16,
    footHazeHi: 50,
  },
  mid: {
    baseColor: 0x3b6168,
    midColor: 0x325558,
    crestColor: 0x4a6f78,
    slopeSpread: 70,
    baseY: -32,
    renderOrder: -12,
    hazeDay: 0.22,
    hazeNight: 0.35,
    seedOffset: 27.7,
    footHazeLo: 18,
    footHazeHi: 50,
  },
  far: {
    baseColor: 0x7093ac,
    midColor: 0x5c7f99,
    crestColor: 0x7c9db5,
    slopeSpread: 85,
    baseY: -36,
    renderOrder: -14,
    hazeDay: 0.42,
    hazeNight: 0.48,
    seedOffset: 43.1,
    footHazeLo: 14,
    footHazeHi: 38,
  },
};

/**
 * Smooth periodic Catmull-Rom interpolation over a circular array of 72 DEM samples.
 */
function sampleCyclicCatmullRom(arr: number[], u: number): number {
  const n = arr.length;
  const wrapped = ((u % n) + n) % n;
  const i1 = Math.floor(wrapped);
  const t = wrapped - i1;

  const p0 = arr[(i1 - 1 + n) % n];
  const p1 = arr[i1 % n];
  const p2 = arr[(i1 + 1) % n];
  const p3 = arr[(i1 + 2) % n];

  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/**
 * Deterministic ridge/spur detail noise so slopes look organically sculpted.
 */
function ridgeNoise(azRad: number, rowT: number, seed: number): number {
  return (
    Math.sin(azRad * 19 + seed) * 0.5 +
    Math.cos(azRad * 37 - rowT * 4.2 + seed * 1.7) * 0.32 +
    Math.sin(azRad * 61 + rowT * 6.5 + seed * 0.6) * 0.18
  );
}

/**
 * Builds a continuous 360° sculpted multi-row low-poly mountain ridge skirt
 * facing inward toward Zarzecze (0, 0, 0).
 */
function buildRidgeRingMesh(
  radius: number,
  yPeaks: number[],
  style: RingStyle
): {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  haze: {
    uHazeColor: { value: THREE.Color };
    uHazeVeil: { value: number };
    uFootHaze: { value: THREE.Vector2 };
  };
} {
  const segs = yPeaks.length * 2; // 144 azimuth segments (every 2.5°)
  const rows = 4; // 5 vertical rings of vertices from base skirt up to DEM crest
  const rowTs = [0.0, 0.28, 0.58, 0.84, 1.0];

  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const cBase = new THREE.Color(style.baseColor);
  const cMid = new THREE.Color(style.midColor);
  const cCrest = new THREE.Color(style.crestColor);
  const cClearing = style.clearingColor ? new THREE.Color(style.clearingColor) : null;
  const tmpColor = new THREE.Color();

  const numCols = segs + 1;

  for (let r = 0; r <= rows; r++) {
    const t = rowTs[r];
    for (let s = 0; s <= segs; s++) {
      const wrapS = s % segs;
      const sampleIdx = (wrapS / segs) * yPeaks.length;
      const azRad = (wrapS / segs) * Math.PI * 2;

      const crestY = Math.max(0.5, sampleCyclicCatmullRom(yPeaks, sampleIdx));
      const detail = ridgeNoise(azRad, t, style.seedOffset);

      // Keep the crest row exact to the real DEM silhouette; sculpt intermediate slope rows
      const slopeEnvelope = Math.sin(t * Math.PI); // 0 at base & crest, 1 at mid-slope
      const yOrganic =
        style.baseY +
        (crestY - style.baseY) * Math.pow(t, 0.92) +
        detail * 3.8 * slopeEnvelope;
      const y = r === rows ? crestY : r === 0 ? style.baseY : yOrganic;

      // Mountain slope projects slightly closer to the viewer at its base
      const radialJitter = detail * 10.5 * slopeEnvelope;
      const rActual = radius - style.slopeSpread * (1 - t) + radialJitter;

      // Coordinate convention: 0° = North (-Z), 90° = East (+X), 180° = South (+Z), 270° = West (-X)
      const x = Math.sin(azRad) * rActual;
      const z = -Math.cos(azRad) * rActual;
      positions.push(x, y, z);

      // Vertex coloring: valley base -> forested mid-slope -> ridge crest
      if (t < 0.5) {
        tmpColor.copy(cBase).lerp(cMid, t / 0.5);
      } else {
        tmpColor.copy(cMid).lerp(cCrest, (t - 0.5) / 0.5);
      }

      // Subtle grassy clearings (polany) on Near Ring mid-slopes
      if (cClearing && t > 0.25 && t < 0.85) {
        const clearingPatch =
          Math.sin(azRad * 13 + 0.8) * Math.cos(azRad * 23 - 1.4) +
          Math.sin(azRad * 31 + t * 5.0) * 0.4;
        if (clearingPatch > 0.55) {
          const blend = THREE.MathUtils.clamp((clearingPatch - 0.55) * 1.1, 0, 0.55);
          tmpColor.lerp(cClearing, blend);
        }
      }

      // Gentle slope-facet variation so flat shading feels crisp and natural
      const shadeJitter = 1.0 + detail * 0.06;
      tmpColor.multiplyScalar(shadeJitter);
      colors.push(tmpColor.r, tmpColor.g, tmpColor.b);
    }
  }

  // Build inward-facing triangles (counter-clockwise when viewed from inside the ring)
  for (let r = 0; r < rows; r++) {
    for (let s = 0; s < segs; s++) {
      const a = r * numCols + s;
      const b = r * numCols + (s + 1);
      const c = (r + 1) * numCols + s;
      const d = (r + 1) * numCols + (s + 1);

      // Viewed from (0, 0, 0) looking outward as az increases clockwise:
      // a = bottom-left, b = bottom-right, c = top-left, d = top-right
      // Counter-clockwise (inward-facing normals): (a, b, d) and (a, d, c)
      indices.push(a, b, d);
      indices.push(a, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.96,
    metalness: 0.0,
    flatShading: true,
    fog: false,
    depthWrite: false,
    depthTest: false,
  });

  // The rings ignore scene fog (they sit beyond its reach), but everything in front of them
  // does not: far terrain and trees turn into flat fog-coloured silhouettes that would cut
  // across a fully coloured slope. So the slope itself dissolves into the fog colour towards
  // its foot, exactly where scene fog is mixed in (after tone mapping), and the same mix
  // carries the weather veil.
  const haze = {
    uHazeColor: { value: new THREE.Color(0xffffff) },
    uHazeVeil: { value: 0 },
    uFootHaze: { value: new THREE.Vector2(style.footHazeLo, style.footHazeHi) },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, haze);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vHazeHeight;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvHazeHeight = (modelMatrix * vec4(transformed, 1.0)).y - cameraPosition.y;'
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying float vHazeHeight;\nuniform vec3 uHazeColor;\nuniform float uHazeVeil;\nuniform vec2 uFootHaze;'
      )
      .replace(
        '#include <fog_fragment>',
        `float footHaze = 1.0 - smoothstep(uFootHaze.x, uFootHaze.y, vHazeHeight);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uHazeColor, max(footHaze, uHazeVeil));`
      );
  };

  const mesh = new THREE.Mesh(geo, material);
  mesh.renderOrder = style.renderOrder;
  mesh.frustumCulled = false;

  return { mesh, material, haze };
}

/**
 * Iconic Maszt RTV na Skrzycznem (slender red-and-white tower + blinking red aviation beacon).
 */
function buildSkrzyczneMast(): {
  group: THREE.Group;
  redMat: THREE.MeshBasicMaterial;
  whiteMat: THREE.MeshBasicMaterial;
  beaconMat: THREE.MeshBasicMaterial;
  haloMat: THREE.MeshBasicMaterial;
  lowerBeaconMat: THREE.MeshBasicMaterial;
} {
  const { x, y, z } = skylineData.landmarks.skrzyczne;
  const g = new THREE.Group();
  g.position.set(x, y - 1.5, z); // anchored slightly into the summit crest

  const redMat = new THREE.MeshBasicMaterial({
    color: 0xdc2626,
    fog: false,
    depthWrite: false,
    depthTest: false,
  });
  const whiteMat = new THREE.MeshBasicMaterial({
    color: 0xf1f5f9,
    fog: false,
    depthWrite: false,
    depthTest: false,
  });

  // Alternating red/white striped tower sections (total height ~28m at r=880m)
  const segments = [
    { h: 7.5, rBot: 2.0, rTop: 1.5, mat: redMat },
    { h: 6.5, rBot: 1.5, rTop: 1.1, mat: whiteMat },
    { h: 6.0, rBot: 1.1, rTop: 0.75, mat: redMat },
    { h: 4.5, rBot: 0.75, rTop: 0.45, mat: whiteMat },
    { h: 4.0, rBot: 0.45, rTop: 0.18, mat: redMat },
  ];

  let curY = 0;
  for (const seg of segments) {
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(seg.rTop, seg.rBot, seg.h, 6),
      seg.mat
    );
    mesh.position.y = curY + seg.h * 0.5;
    mesh.renderOrder = -11;
    mesh.frustumCulled = false;
    g.add(mesh);
    curY += seg.h;
  }

  // Primary blinking red aviation beacon at mast top
  const beaconMat = new THREE.MeshBasicMaterial({
    color: 0xff2a2a,
    fog: false,
    depthWrite: false,
    depthTest: false,
  });
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(1.75, 10, 10), beaconMat);
  beacon.position.y = curY + 1.0;
  beacon.renderOrder = -11;
  beacon.frustumCulled = false;
  g.add(beacon);

  // Soft additive red glow halo around the top beacon
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0xff3b3b,
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    fog: false,
    depthWrite: false,
    // Transparent, so drawn after the village: must depth-test or it shows through buildings
    depthTest: true,
  });
  const halo = new THREE.Mesh(new THREE.SphereGeometry(4.4, 10, 10), haloMat);
  halo.position.y = curY + 1.0;
  halo.renderOrder = -11;
  halo.frustumCulled = false;
  g.add(halo);

  // Secondary mid-mast red obstruction light
  const lowerBeaconMat = new THREE.MeshBasicMaterial({
    color: 0xff2a2a,
    fog: false,
    depthWrite: false,
    depthTest: false,
  });
  const lowerBeacon = new THREE.Mesh(new THREE.SphereGeometry(1.1, 8, 8), lowerBeaconMat);
  lowerBeacon.position.y = curY * 0.55;
  lowerBeacon.renderOrder = -11;
  lowerBeacon.frustumCulled = false;
  g.add(lowerBeacon);

  return { group: g, redMat, whiteMat, beaconMat, haloMat, lowerBeaconMat };
}

/**
 * Subtle warm summit lights on Góra Żar across Jezioro Żywieckie (visible at dusk & night).
 */
function buildGoraZarLights(): {
  group: THREE.Group;
  lightMats: THREE.MeshBasicMaterial[];
} {
  const { x, y, z, az } = skylineData.landmarks.goraZar;
  const g = new THREE.Group();
  g.position.set(x, y + 1.2, z);

  // Tangent vector along the ridge at Góra Żar's azimuth
  const azRad = (az * Math.PI) / 180;
  const tx = Math.cos(azRad);
  const tz = Math.sin(azRad);

  const offsets = [
    { d: -11, dy: -1.4, size: 1.5 },
    { d: 0, dy: 0.4, size: 2.0 },
    { d: 10, dy: -1.0, size: 1.4 },
  ];

  const lightMats: THREE.MeshBasicMaterial[] = [];

  for (const off of offsets) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffd27d,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      fog: false,
      depthWrite: false,
      // Transparent, so drawn after the village: must depth-test or it shows through buildings
      depthTest: true,
    });
    lightMats.push(mat);

    const bulb = new THREE.Mesh(new THREE.SphereGeometry(off.size, 8, 8), mat);
    bulb.position.set(tx * off.d, off.dy, tz * off.d);
    bulb.renderOrder = -11;
    bulb.frustumCulled = false;
    g.add(bulb);
  }

  return { group: g, lightMats };
}

export function buildBeskidySkyline(): BeskidySkylineResult {
  const group = new THREE.Group();
  group.name = 'BeskidySkyline360';

  const farRing = buildRidgeRingMesh(
    skylineData.rings.far.radius,
    skylineData.rings.far.yPeak,
    RING_STYLES.far
  );
  const midRing = buildRidgeRingMesh(
    skylineData.rings.mid.radius,
    skylineData.rings.mid.yPeak,
    RING_STYLES.mid
  );
  const nearRing = buildRidgeRingMesh(
    skylineData.rings.near.radius,
    skylineData.rings.near.yPeak,
    RING_STYLES.near
  );

  group.add(farRing.mesh);
  group.add(midRing.mesh);
  group.add(nearRing.mesh);

  const skrzyczneMast = buildSkrzyczneMast();
  group.add(skrzyczneMast.group);

  const goraZarLights = buildGoraZarLights();
  group.add(goraZarLights.group);

  const ringEntries = [
    { mesh: nearRing.mesh, mat: nearRing.material, haze: nearRing.haze, style: RING_STYLES.near, fadeStart: 0.15, fadeEnd: 1.0 },
    { mesh: midRing.mesh, mat: midRing.material, haze: midRing.haze, style: RING_STYLES.mid, fadeStart: 0.08, fadeEnd: 0.85 },
    { mesh: farRing.mesh, mat: farRing.material, haze: farRing.haze, style: RING_STYLES.far, fadeStart: 0.0, fadeEnd: 0.69 },
  ];

  // Reusable scratch colors to avoid per-frame allocations
  const whiteCol = new THREE.Color(0xffffff);
  const nightTint = new THREE.Color(0x1b2b46);
  const targetCol = new THREE.Color();
  const emissiveCol = new THREE.Color();
  const beaconOn = new THREE.Color(0xff2b2b);
  const beaconDim = new THREE.Color(0x4a0f0f);
  const mastRedDay = new THREE.Color(0xdc2626);
  const mastRedNight = new THREE.Color(0x2d1620);
  const mastWhiteDay = new THREE.Color(0xf1f5f9);
  const mastWhiteNight = new THREE.Color(0x28364a);

  const update = (
    elapsedTime: number,
    dayFactor: number,
    skyColor: THREE.Color,
    anchorPos?: THREE.Vector3
  ): void => {
    // Keep the distant 360° horizon centered horizontally on the player so the rings
    // always remain cleanly inside camera.far (1100 m) with natural far-horizon parallax.
    if (anchorPos) {
      group.position.set(anchorPos.x, 0, anchorPos.z);
    }

    const df = THREE.MathUtils.clamp(dayFactor, 0, 1);
    const nightFactor = 1 - df;

    // Smooth atmospheric day/sunset/night tinting for each depth layer
    for (const { mat, style } of ringEntries) {
      const haze = THREE.MathUtils.lerp(style.hazeNight, style.hazeDay, df);
      targetCol.copy(nightTint).lerp(whiteCol, df);
      targetCol.lerp(skyColor, haze);
      mat.color.copy(targetCol);

      // Subtle atmospheric sky-glow emissive so distant ridges read as layered silhouettes at dusk/night
      emissiveCol.copy(skyColor).multiplyScalar(0.12 + style.hazeDay * 0.45);
      mat.emissive.copy(emissiveCol);
      mat.emissiveIntensity = 0.22 + nightFactor * 0.38;
    }

    // Dim the mast structure naturally at night while keeping red aviation beacons vivid
    skrzyczneMast.redMat.color.copy(mastRedNight).lerp(mastRedDay, df);
    skrzyczneMast.whiteMat.color.copy(mastWhiteNight).lerp(mastWhiteDay, df);

    // Blinking red aviation warning light on Maszt RTV na Skrzycznem (~0.75 Hz pulse)
    const pulseWave = Math.sin(elapsedTime * Math.PI * 1.5);
    const blink = THREE.MathUtils.smoothstep(pulseWave, -0.15, 0.45);
    const nightBoost = 0.35 + nightFactor * 0.65;

    skrzyczneMast.beaconMat.color.copy(beaconDim).lerp(beaconOn, blink);
    skrzyczneMast.haloMat.opacity = blink * (0.18 + nightFactor * 0.72);
    skrzyczneMast.lowerBeaconMat.color
      .copy(beaconDim)
      .lerp(beaconOn, 0.35 + 0.65 * nightBoost * (0.5 + 0.5 * blink));

    // Warm summit lights on Góra Żar across Jezioro Żywieckie (fade in at dusk/night)
    const zarVis = THREE.MathUtils.smoothstep(nightFactor, 0.15, 0.75);
    for (let i = 0; i < goraZarLights.lightMats.length; i++) {
      const shimmer = 0.85 + 0.15 * Math.sin(elapsedTime * 2.1 + i * 2.3);
      goraZarLights.lightMats[i].opacity = zarVis * 0.85 * shimmer;
    }
  };

  /**
   * Veils the distant mountain rings and summit landmarks into weather fog/rain mist
   * while keeping them in the opaque pass (so they always render behind buildings/trees).
   */
  const setWeatherFog = (fogCover: number, fogColor: THREE.Color): void => {
    const fc = THREE.MathUtils.clamp(fogCover, 0, 1);

    for (const entry of ringEntries) {
      const veil = THREE.MathUtils.smoothstep(fc, entry.fadeStart, entry.fadeEnd);
      entry.mesh.visible = veil < 0.96;
      entry.haze.uHazeColor.value.copy(fogColor);
      entry.haze.uHazeVeil.value = veil;
    }

    // Skrzyczne RTV mast sits on the mid-distance ridge (~880 m)
    const mastVeil = THREE.MathUtils.smoothstep(fc, 0.08, 0.85);
    skrzyczneMast.group.visible = mastVeil < 0.95;
    if (mastVeil > 0.001 && skrzyczneMast.group.visible) {
      skrzyczneMast.redMat.color.lerp(fogColor, mastVeil);
      skrzyczneMast.whiteMat.color.lerp(fogColor, mastVeil);
      skrzyczneMast.beaconMat.color.lerp(fogColor, mastVeil);
      skrzyczneMast.lowerBeaconMat.color.lerp(fogColor, mastVeil);
    }
    skrzyczneMast.haloMat.opacity *= 1 - mastVeil;

    // Góra Żar summit lights fade into the lake mist
    const zarVis = 1 - THREE.MathUtils.smoothstep(fc, 0.0, 0.69);
    goraZarLights.group.visible = zarVis > 0.01;
    for (const mat of goraZarLights.lightMats) {
      mat.opacity *= zarVis;
    }
  };

  return { group, update, setWeatherFog };
}
