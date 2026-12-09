import * as THREE from 'three';

/** One horizontal cross-section of a lofted body part. */
export interface LoftSection {
  y: number;
  /** Half-width (X). */
  rx: number;
  /** Half-depth (Z); defaults to `rx`. */
  rz?: number;
  /** Centre offsets, so a part can lean, bulge (calf, chest) or grow a toe. */
  x?: number;
  z?: number;
}

/**
 * Skins a stack of elliptical cross-sections into one continuous, smooth-shaded mesh.
 * This is what keeps the characters from looking like stacked balls and sticks: a torso,
 * a limb or a head is a single surface whose silhouette is controlled ring by ring.
 *
 * `power` > 2 squares the section off (superellipse), which reads as a ribcage or a shoe
 * rather than a tube.
 */
export function loft(sections: LoftSection[], radial = 14, power = 2): THREE.BufferGeometry {
  const rings = [...sections].sort((a, b) => a.y - b.y);
  const positions: number[] = [];
  const indices: number[] = [];
  const exp = 2 / power;

  for (const s of rings) {
    const rz = s.rz ?? s.rx;
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const c = Math.cos(a);
      const sn = Math.sin(a);
      positions.push(
        (s.x ?? 0) + s.rx * Math.sign(c) * Math.pow(Math.abs(c), exp),
        s.y,
        (s.z ?? 0) + rz * Math.sign(sn) * Math.pow(Math.abs(sn), exp)
      );
    }
  }
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const j1 = (j + 1) % radial;
      const a = i * radial + j;
      const b = i * radial + j1;
      const c = (i + 1) * radial + j;
      const d = (i + 1) * radial + j1;
      indices.push(a, c, b, b, c, d);
    }
  }
  // End caps share the ring vertices, so the ends shade as soft domes rather than hard discs
  const bottom = rings[0];
  const top = rings[rings.length - 1];
  const bottomIdx = positions.length / 3;
  positions.push(bottom.x ?? 0, bottom.y, bottom.z ?? 0);
  const topIdx = bottomIdx + 1;
  positions.push(top.x ?? 0, top.y, top.z ?? 0);
  const topStart = (rings.length - 1) * radial;
  for (let j = 0; j < radial; j++) {
    const j1 = (j + 1) % radial;
    indices.push(bottomIdx, j, j1);
    indices.push(topIdx, topStart + j1, topStart + j);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** A limb segment hanging along -Y from its joint, tapering from `r0` to `r1` with rounded ends. */
export function limbSegment(
  length: number,
  r0: number,
  r1: number,
  opts: { bulge?: number; bulgeAt?: number; bulgeZ?: number; depth?: number; radial?: number } = {}
): THREE.BufferGeometry {
  const { bulge = 0, bulgeAt = 0.3, bulgeZ = 0, depth = 1, radial = 10 } = opts;
  // Domed top so the joint end reads as a shoulder / hip rather than a cut tube
  const sections: LoftSection[] = [
    { y: r0 * 0.92, rx: r0 * 0.32, rz: r0 * 0.32 * depth },
    { y: r0 * 0.72, rx: r0 * 0.64, rz: r0 * 0.64 * depth },
    { y: r0 * 0.38, rx: r0 * 0.9, rz: r0 * 0.9 * depth },
  ];
  const steps = 5;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    // Smooth muscle swell centred on `bulgeAt`
    const swell = bulge * Math.exp(-Math.pow((t - bulgeAt) / 0.28, 2));
    const r = r0 + (r1 - r0) * t + swell;
    sections.push({ y: -length * t, rx: r, rz: r * depth, z: bulgeZ * swell });
  }
  sections.push({ y: -length - r1 * 0.6, rx: r1 * 0.6, rz: r1 * 0.6 * depth });
  return loft(sections, radial);
}

export interface HeadMaterials {
  skin: THREE.Material;
  /** Omit for a bare scalp (e.g. under a helmet). */
  hair?: THREE.Material;
  dark: THREE.Material;
}

/**
 * Head and neck with a real jawline, ears, nose and eyes. Origin = base of the neck,
 * chin at y ≈ 0.045, eye line at y ≈ 0.185, crown at y ≈ 0.28. Faces -Z.
 */
export function buildHead(mats: HeadMaterials): THREE.Group {
  const g = new THREE.Group();
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, shadow = true): THREE.Mesh => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = shadow;
    g.add(m);
    return m;
  };

  add(new THREE.CylinderGeometry(0.044, 0.05, 0.12, 10), mats.skin).position.set(0, 0.02, 0.012);

  // Skull: narrow chin, wider cheekbones, deeper front-to-back than it is wide
  add(
    loft(
      [
        { y: 0.043, rx: 0.026, rz: 0.03, z: -0.03 },
        { y: 0.058, rx: 0.05, rz: 0.06, z: -0.018 },
        { y: 0.095, rx: 0.067, rz: 0.085, z: -0.006 },
        { y: 0.145, rx: 0.076, rz: 0.096 },
        { y: 0.195, rx: 0.079, rz: 0.1, z: 0.002 },
        { y: 0.235, rx: 0.073, rz: 0.094, z: 0.004 },
        { y: 0.262, rx: 0.054, rz: 0.07, z: 0.005 },
        { y: 0.277, rx: 0.026, rz: 0.034, z: 0.005 },
      ],
      16
    ),
    mats.skin
  );

  const nose = add(new THREE.SphereGeometry(0.017, 8, 6), mats.skin, false);
  nose.scale.set(0.8, 1.5, 1.1);
  nose.rotation.x = -0.35;
  nose.position.set(0, 0.156, -0.097);
  for (const side of [-1, 1]) {
    const eye = add(new THREE.SphereGeometry(0.011, 8, 6), mats.dark, false);
    eye.scale.set(1, 1.15, 0.6);
    eye.position.set(side * 0.031, 0.187, -0.091);
    const ear = add(new THREE.SphereGeometry(0.022, 8, 6), mats.skin, false);
    ear.scale.set(0.4, 1, 0.7);
    ear.position.set(side * 0.079, 0.165, 0.012);
    const brow = add(new THREE.BoxGeometry(0.03, 0.007, 0.01), mats.hair ?? mats.dark, false);
    brow.position.set(side * 0.032, 0.207, -0.091);
    brow.rotation.set(0, side * -0.38, side * -0.08);
  }

  if (mats.hair) {
    // Short cut: a fringe over the forehead, swept back and down to the nape behind the ears
    add(
      loft(
        [
          { y: 0.092, rx: 0.062, rz: 0.036, z: 0.064 },
          { y: 0.125, rx: 0.076, rz: 0.048, z: 0.058 },
          { y: 0.165, rx: 0.083, rz: 0.058, z: 0.05 },
          { y: 0.2, rx: 0.086, rz: 0.084, z: 0.026 },
          { y: 0.222, rx: 0.085, rz: 0.1, z: 0.008 },
          { y: 0.25, rx: 0.076, rz: 0.094, z: 0.006 },
          { y: 0.276, rx: 0.056, rz: 0.072, z: 0.008 },
          { y: 0.29, rx: 0.026, rz: 0.034, z: 0.01 },
        ],
        16
      ),
      mats.hair
    );
  }
  return g;
}

/** Relaxed mitten hand hanging along -Y from the wrist, palm facing the body (±X). */
export function buildHand(skin: THREE.Material, side: number): THREE.Group {
  const g = new THREE.Group();
  const palm = new THREE.Mesh(
    loft(
      [
        { y: 0.01, rx: 0.02, rz: 0.026 },
        { y: -0.035, rx: 0.022, rz: 0.04 },
        { y: -0.085, rx: 0.021, rz: 0.04, z: -0.004 },
        { y: -0.13, rx: 0.017, rz: 0.03, z: -0.01 },
        { y: -0.155, rx: 0.009, rz: 0.016, z: -0.014 },
      ],
      8
    ),
    skin
  );
  palm.castShadow = true;
  g.add(palm);
  const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.011, 0.04, 3, 6), skin);
  thumb.position.set(-side * 0.008, -0.055, -0.044);
  thumb.rotation.x = 0.45;
  g.add(thumb);
  return g;
}
