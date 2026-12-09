import * as THREE from 'three';
import type { RadioStatus } from '../audio/AudioManager';

/** Driver seat side: -1 = left-hand drive (European spec), +1 = right-hand drive. */
const DRIVER_SIDE = -1;
/** Lateral offset of the driver's seat centreline from the car centreline (m). */
export const SKYLINE_DRIVER_X = DRIVER_SIDE * 0.36;

/**
 * First-person Nissan Skyline GT-R R34 cockpit interior, left-hand drive.
 * Dimensions follow the exterior shell (body-local space, -Z = forward):
 * windshield base at z ≈ -0.95 / y ≈ 0.95, header at z ≈ -0.25 / y ≈ 1.29,
 * door inner skin at |x| ≈ 0.78, beltline at y ≈ 0.97.
 * - Full-width dashboard meeting the windshield base, low gauge hood, centre MFD pod & stack
 * - Door cards, headliner and A-pillar trims hiding the painted shell from inside
 * - 3-spoke steering wheel with gloved hands and forearms animated by steering
 * - Live speedometer and tachometer needles
 */
export class SkylineInterior {
  public readonly group = new THREE.Group();

  private readonly wheelPivot = new THREE.Group();
  private readonly leftWrist = new THREE.Object3D();
  private readonly rightWrist = new THREE.Object3D();
  private readonly leftForearm: THREE.Mesh;
  private readonly rightForearm: THREE.Mesh;
  // Elbows rest low beside the seat so forearms rise into view from the bottom of the frame
  private readonly leftShoulder = new THREE.Vector3(SKYLINE_DRIVER_X - 0.24, 0.6, 0.12);
  private readonly rightShoulder = new THREE.Vector3(SKYLINE_DRIVER_X + 0.24, 0.6, 0.12);
  private readonly speedNeedle = new THREE.Group();
  private readonly tachNeedle = new THREE.Group();
  private readonly boostNeedle = new THREE.Group();

  // Scratch vectors (zero per-frame allocations)
  private readonly tmpWrist = new THREE.Vector3();
  private readonly tmpMid = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly upVec = new THREE.Vector3(0, 1, 0);

  // Working mirrors: one wide rear-facing render shared by the centre and both door mirrors,
  // each glass showing its own horizontally flipped slice of it.
  private readonly mirrorTarget = new THREE.WebGLRenderTarget(512, 128, {
    type: THREE.HalfFloatType,
    generateMipmaps: false,
  });
  private readonly mirrorCamera = new THREE.PerspectiveCamera(28, 4, 0.4, 900);
  private readonly doorMirrorGlasses = new Map<-1 | 1, THREE.Mesh>();

  private headUnitTexture!: THREE.CanvasTexture;
  private headUnitCtx!: CanvasRenderingContext2D;
  private radioDisplayKey = '';

  private currentWheelAngle = 0;
  private shownRpm = 0.1;

  constructor() {
    this.group.visible = false;

    const dashMat = new THREE.MeshStandardMaterial({ color: 0x24282f, roughness: 0.9, metalness: 0.02 });
    const dashFaceMat = new THREE.MeshStandardMaterial({ color: 0x2c313a, roughness: 0.82, metalness: 0.04 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x4a515c, roughness: 0.5, metalness: 0.4 });
    const blackMat = new THREE.MeshStandardMaterial({ color: 0x0c0e12, roughness: 0.75, metalness: 0.05 });
    const leatherMat = new THREE.MeshStandardMaterial({ color: 0x16191f, roughness: 0.62, metalness: 0.08 });
    const clothMat = new THREE.MeshStandardMaterial({ color: 0x3a3f48, roughness: 0.96, metalness: 0 });
    const headlinerMat = new THREE.MeshStandardMaterial({
      color: 0x565b63,
      roughness: 1,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const gloveMat = new THREE.MeshStandardMaterial({ color: 0x2a303a, roughness: 0.72, metalness: 0.08 });
    const gloveStitchMat = new THREE.MeshStandardMaterial({ color: 0x3b4452, roughness: 0.75, metalness: 0.06 });
    const sleeveMat = new THREE.MeshStandardMaterial({ color: 0x212c40, roughness: 0.86, metalness: 0.05 });
    const redAccentMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.42, metalness: 0.15 });

    const driverX = SKYLINE_DRIVER_X;
    const side = DRIVER_SIDE;
    const add = (mesh: THREE.Object3D): void => {
      this.group.add(mesh);
    };

    // === 1. FULL-WIDTH DASHBOARD ===
    // Side profile (z, y) extruded across the cabin: top pad runs from the windshield base back
    // to a rounded brow, then the fascia drops toward the footwell.
    const profile = new THREE.Shape();
    profile.moveTo(-1.0, 0.5);
    profile.lineTo(-1.0, 0.965);
    profile.lineTo(-0.62, 0.925);
    profile.quadraticCurveTo(-0.53, 0.915, -0.52, 0.86);
    profile.lineTo(-0.5, 0.66);
    profile.lineTo(-0.56, 0.5);
    profile.closePath();
    const dashWidth = 1.56;
    const dashGeo = new THREE.ExtrudeGeometry(profile, { depth: dashWidth, bevelEnabled: false, curveSegments: 8 });
    // Shape (x=z, y=y) extruded along +z → rotate so the extrusion runs across the car (x axis)
    dashGeo.rotateY(-Math.PI / 2);
    dashGeo.translate(dashWidth / 2, 0, 0);
    add(new THREE.Mesh(dashGeo, dashMat));

    // Lighter lower fascia band (passenger side glovebox + driver knee panel)
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.2, 0.012), dashFaceMat);
    fascia.position.set(0, 0.75, -0.505);
    fascia.rotation.x = -0.1;
    add(fascia);
    const gloveboxSeam = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.006, 0.004), blackMat);
    gloveboxSeam.position.set(-driverX + 0.04 * side, 0.8, -0.502);
    add(gloveboxSeam);

    // Round outer air vents
    for (const vx of [-0.68, 0.68]) {
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.043, 0.043, 0.02, 18), trimMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(vx, 0.845, -0.512);
      add(ring);
      const core = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.024, 18), blackMat);
      core.rotation.x = Math.PI / 2;
      core.position.set(vx, 0.845, -0.511);
      add(core);
    }

    // === 2. INSTRUMENT BINNACLE (low hood, recessed dials) ===
    // The pod sits proud of the fascia so the dials read through the upper half of the wheel.
    const hoodW = 0.185;
    const hoodBottom = 0.75;
    const hoodTop = 0.945;
    const clusterW = 0.32;
    const clusterH = 0.1275;
    const clusterY = 0.845;
    const hoodShape = new THREE.Shape();
    hoodShape.moveTo(-hoodW, hoodBottom);
    hoodShape.lineTo(-hoodW, hoodTop - 0.06);
    hoodShape.quadraticCurveTo(-hoodW, hoodTop - 0.005, -hoodW + 0.07, hoodTop);
    hoodShape.lineTo(hoodW - 0.07, hoodTop);
    hoodShape.quadraticCurveTo(hoodW, hoodTop - 0.005, hoodW, hoodTop - 0.06);
    hoodShape.lineTo(hoodW, hoodBottom);
    hoodShape.closePath();
    const holeW = hoodW - 0.016;
    const holeTop = hoodTop - 0.018;
    const hoodHole = new THREE.Path();
    hoodHole.moveTo(-holeW, hoodBottom + 0.02);
    hoodHole.lineTo(holeW, hoodBottom + 0.02);
    hoodHole.lineTo(holeW, holeTop - 0.045);
    hoodHole.quadraticCurveTo(holeW, holeTop - 0.002, holeW - 0.058, holeTop);
    hoodHole.lineTo(-holeW + 0.058, holeTop);
    hoodHole.quadraticCurveTo(-holeW, holeTop - 0.002, -holeW, holeTop - 0.045);
    hoodHole.closePath();
    hoodShape.holes.push(hoodHole);
    const hood = new THREE.Mesh(
      new THREE.ExtrudeGeometry(hoodShape, { depth: 0.24, bevelEnabled: false, curveSegments: 8 }),
      dashMat
    );
    hood.position.set(driverX, 0, -0.68);
    add(hood);
    const hoodBack = new THREE.Mesh(new THREE.PlaneGeometry(hoodW * 2, hoodTop - hoodBottom), blackMat);
    hoodBack.position.set(driverX, (hoodTop + hoodBottom) / 2, -0.492);
    add(hoodBack);

    const clusterFace = new THREE.Mesh(
      new THREE.PlaneGeometry(clusterW, clusterH),
      new THREE.MeshBasicMaterial({ map: this.createGaugeClusterTexture() })
    );
    clusterFace.position.set(driverX, clusterY, -0.468);
    clusterFace.rotation.x = -0.22;
    add(clusterFace);

    // Live needles (canvas dial centres mapped onto the cluster face)
    const needleMat = new THREE.MeshBasicMaterial({ color: 0xff3b30 });
    const capMat = new THREE.MeshBasicMaterial({ color: 0x1e293b });
    const placeNeedle = (pivot: THREE.Group, cx: number, cy: number, len: number): void => {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(len, 0.003, 0.001), needleMat);
      blade.position.x = len * 0.4;
      const cap = new THREE.Mesh(new THREE.CircleGeometry(0.0055, 12), capMat);
      cap.position.z = 0.001;
      pivot.add(blade, cap);
      pivot.position.set((cx / 512 - 0.5) * clusterW, (0.5 - cy / 204) * clusterH, 0.002);
      clusterFace.add(pivot);
    };
    placeNeedle(this.speedNeedle, 88, 112, 0.037);
    placeNeedle(this.tachNeedle, 256, 102, 0.047);
    placeNeedle(this.boostNeedle, 424, 112, 0.037);
    this.setNeedle(this.speedNeedle, 0);
    this.setNeedle(this.tachNeedle, 0.1);
    this.setNeedle(this.boostNeedle, 0.3);

    // === 3. CENTRE MFD POD, VENTS, HEAD UNIT, CLIMATE ===
    const mfdYaw = side * 0.2; // screen turned toward the driver
    const mfdPod = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.115, 0.16), dashMat);
    mfdPod.position.set(0, 0.965, -0.6);
    mfdPod.rotation.y = mfdYaw;
    add(mfdPod);
    const mfdScreen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.19, 0.082),
      new THREE.MeshBasicMaterial({ map: this.createMfdTexture() })
    );
    mfdScreen.position.set(0, 0, 0.0815);
    mfdPod.add(mfdScreen);

    for (const vx of [-0.065, 0.065]) {
      const vent = new THREE.Mesh(new THREE.BoxGeometry(0.105, 0.05, 0.012), blackMat);
      vent.position.set(vx, 0.865, -0.513);
      add(vent);
      for (const sy of [-0.012, 0.012]) {
        const slat = new THREE.Mesh(new THREE.BoxGeometry(0.097, 0.004, 0.004), trimMat);
        slat.position.set(vx, 0.865 + sy, -0.506);
        add(slat);
      }
    }

    const stack = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.34, 0.06), dashFaceMat);
    stack.position.set(0, 0.66, -0.485);
    stack.rotation.x = -0.12;
    add(stack);
    const headUnit = new THREE.Mesh(
      new THREE.PlaneGeometry(0.2, 0.075),
      new THREE.MeshBasicMaterial({ map: this.createHeadUnitTexture() })
    );
    headUnit.position.set(0, 0.07, 0.0305);
    stack.add(headUnit);
    for (const kx of [-0.07, 0, 0.07]) {
      const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.019, 0.016, 14), trimMat);
      knob.rotation.x = Math.PI / 2;
      knob.position.set(kx, -0.035, 0.037);
      stack.add(knob);
    }

    // Transmission tunnel, gear lever
    const tunnel = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.26, 1.1), dashFaceMat);
    tunnel.position.set(0, 0.4, 0.06);
    add(tunnel);
    const boot = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.05, 0.07, 10), leatherMat);
    boot.position.set(0, 0.565, -0.12);
    add(boot);
    const lever = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.11, 8), trimMat);
    lever.position.set(0, 0.64, -0.12);
    add(lever);
    const shiftKnob = new THREE.Mesh(new THREE.SphereGeometry(0.026, 12, 10), leatherMat);
    shiftKnob.position.set(0, 0.705, -0.12);
    add(shiftKnob);

    // === 4. CABIN SHELL TRIM (hides the painted body shell from inside) ===
    for (const sx of [-1, 1]) {
      // Door card leaning in with the tumblehome, soft cloth insert and armrest
      const card = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.68, 1.9), dashMat);
      card.position.set(sx * 0.775, 0.63, 0.2);
      card.rotation.z = sx * 0.1;
      add(card);
      const insert = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.2, 0.95), clothMat);
      insert.position.set(sx * 0.752, 0.74, 0.05);
      insert.rotation.z = sx * 0.1;
      add(insert);
      const armrest = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.045, 0.6), leatherMat);
      armrest.position.set(sx * 0.735, 0.62, 0.15);
      add(armrest);
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.022, 0.09), trimMat);
      handle.position.set(sx * 0.742, 0.83, -0.33);
      add(handle);

      // A-pillar inner trim following the windshield edge
      const pillarBase = new THREE.Vector3(sx * 0.705, 0.97, -0.9);
      const pillarTop = new THREE.Vector3(sx * 0.555, 1.285, -0.24);
      const pillarLen = pillarBase.distanceTo(pillarTop);
      const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.03, pillarLen, 8), dashMat);
      pillar.position.copy(pillarBase).add(pillarTop).multiplyScalar(0.5);
      pillar.quaternion.setFromUnitVectors(this.upVec, pillarTop.clone().sub(pillarBase).normalize());
      add(pillar);
    }

    // Headliner under the roof skin
    const headliner = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.56), headlinerMat);
    headliner.rotation.x = Math.PI / 2;
    headliner.position.set(0, 1.296, 0.53);
    add(headliner);
    // Rear-view mirror hanging from the windshield header
    const mirrorStem = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.06, 6), trimMat);
    mirrorStem.position.set(0, 1.262, -0.3);
    add(mirrorStem);
    const mirrorBody = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.052, 0.024), blackMat);
    mirrorBody.position.set(0, 1.222, -0.3);
    mirrorBody.rotation.y = side * 0.3;
    add(mirrorBody);
    const mirrorMat = new THREE.MeshBasicMaterial({
      map: this.mirrorTarget.texture,
      color: 0xffffff,
      transparent: false,
      depthWrite: true,
      fog: false,
    });
    // Slice of the rear render shown by a glass: u runs right-to-left so the image is mirrored
    const mirrorGlassGeo = (w: number, h: number, centreU: number, vSpan: number) => {
      const geo = new THREE.PlaneGeometry(w, h);
      this.cropMirrorGlass(geo, w / h, centreU, vSpan);
      return geo;
    };
    const mirrorGlass = new THREE.Mesh(mirrorGlassGeo(0.184, 0.04, 0.5, 0.36), mirrorMat);
    mirrorGlass.position.z = 0.0125;
    mirrorBody.add(mirrorGlass);

    // Door mirror glasses seated in the exterior housings (their own dark glass is hidden in
    // cockpit view). Left glass shows the left-rear slice of the render, right the right-rear.
    for (const sx of [-1, 1] as const) {
      // Fallback while the exterior asset loads; replaced by its exact glass triangles.
      const glass = new THREE.Mesh(mirrorGlassGeo(0.1642, 0.1061, sx < 0 ? 0.78 : 0.22, 0.82), mirrorMat);
      glass.position.set(sx * 0.8716, 0.9755, -0.4101);
      glass.rotation.y = -sx * 0.57;
      this.doorMirrorGlasses.set(sx, glass);
      add(glass);
    }

    // Rear-facing camera just behind the boot lid, so the car's own body never blocks the view
    this.mirrorCamera.position.set(0, 1.02, 2.4);
    this.mirrorCamera.rotation.y = Math.PI;
    add(this.mirrorCamera);

    // === 5. STEERING COLUMN & 3-SPOKE WHEEL ===
    const wheelTilt = -0.36;
    const wheelCenter = new THREE.Vector3(driverX, 0.79, -0.28);

    const column = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 0.34, 12), blackMat);
    column.rotation.x = Math.PI / 2 + wheelTilt;
    column.position.set(
      driverX,
      wheelCenter.y - 0.19 * Math.sin(-wheelTilt),
      wheelCenter.z - 0.19 * Math.cos(wheelTilt)
    );
    add(column);
    // Indicator and wiper stalks
    for (const sx of [-1, 1]) {
      const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.009, 0.13, 6), blackMat);
      stalk.rotation.z = Math.PI / 2 - sx * 0.25;
      stalk.position.set(driverX + sx * 0.095, wheelCenter.y + 0.04, wheelCenter.z - 0.1);
      add(stalk);
    }

    this.wheelPivot.position.copy(wheelCenter);
    this.wheelPivot.rotation.x = wheelTilt;
    add(this.wheelPivot);

    const wheelRadius = 0.165;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(wheelRadius, 0.0165, 14, 40), leatherMat);
    this.wheelPivot.add(rim);

    // Centre airbag pad + GT-R emblem
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.066, 0.04, 20), leatherMat);
    hub.rotation.x = Math.PI / 2;
    hub.position.z = -0.012;
    this.wheelPivot.add(hub);

    const gtrBadge = new THREE.Mesh(
      new THREE.CircleGeometry(0.026, 16),
      new THREE.MeshBasicMaterial({ map: this.createGtrBadgeTexture() })
    );
    gtrBadge.position.z = 0.009;
    this.wheelPivot.add(gtrBadge);

    // Spokes at 9, 3 and 6 o'clock
    const spokeLen = wheelRadius - 0.05;
    for (const sx of [-1, 1]) {
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(spokeLen, 0.034, 0.014), trimMat);
      spoke.position.set(sx * (0.05 + spokeLen / 2), -0.004, -0.012);
      this.wheelPivot.add(spoke);
    }
    const spokeBottom = new THREE.Mesh(new THREE.BoxGeometry(0.04, spokeLen, 0.014), trimMat);
    spokeBottom.position.set(0, -(0.05 + spokeLen / 2), -0.012);
    this.wheelPivot.add(spokeBottom);

    // === 6. GLOVED HANDS + FOREARMS ===
    this.buildHandOnRim(-1, wheelRadius, gloveMat, gloveStitchMat, redAccentMat, this.leftWrist);
    this.buildHandOnRim(1, wheelRadius, gloveMat, gloveStitchMat, redAccentMat, this.rightWrist);

    const forearmGeo = new THREE.CylinderGeometry(0.032, 0.042, 1.0, 10);
    this.leftForearm = new THREE.Mesh(forearmGeo, sleeveMat);
    this.rightForearm = new THREE.Mesh(forearmGeo, sleeveMat);
    this.group.add(this.leftForearm, this.rightForearm);

    this.updateSteering(0, 1);
  }

  private cropMirrorGlass(geometry: THREE.BufferGeometry, aspect: number, centreU: number, vSpan: number): void {
    const uSpan = aspect / this.mirrorCamera.aspect * vSpan;
    const uv = geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, centreU + uSpan * (0.5 - uv.getX(i)), 0.5 + vSpan * (uv.getY(i) - 0.5));
    }
    uv.needsUpdate = true;
  }

  /** Exact glass is supplied in body-local space, including its fitted outline and tilt. */
  public setDoorMirrorGeometry(side: -1 | 1, geometry: THREE.BufferGeometry): void {
    const glass = this.doorMirrorGlasses.get(side)!;
    geometry.computeBoundingBox();
    const size = geometry.boundingBox!.getSize(new THREE.Vector3());
    this.cropMirrorGlass(geometry, Math.hypot(size.x, size.z) / size.y, side < 0 ? 0.78 : 0.22, 0.82);
    glass.geometry.dispose();
    glass.geometry = geometry;
    glass.position.set(0, 0, 0);
    glass.rotation.set(0, 0, 0);
  }

  /** One shared capture every visible frame. Call AFTER the main scene render. */
  public renderMirrors(renderer: THREE.WebGLRenderer, scene: THREE.Scene, fineVegetation?: THREE.Object3D): void {
    if (!this.group.visible) return;
    const prevTarget = renderer.getRenderTarget();
    const prevFace = renderer.getActiveCubeFace();
    const prevMip = renderer.getActiveMipmapLevel();
    const prevShadowUpdate = renderer.shadowMap.autoUpdate;
    const prevShadowNeedsUpdate = renderer.shadowMap.needsUpdate;
    const prevWorldUpdate = scene.matrixWorldAutoUpdate;
    const prevVegetationVisible = fineVegetation?.visible;
    try {
      // The main render just refreshed transforms and shadows. Reuse both; lower
      // resolution alone cannot remove the CPU cost of walking the world again.
      scene.matrixWorldAutoUpdate = false;
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = false;
      // Tiny blades/bushes/reeds are subpixel detail here. Keep terrain, trees,
      // vehicles, people, crossings, weather and lights in the reflection.
      if (fineVegetation) fineVegetation.visible = false;
      renderer.setRenderTarget(this.mirrorTarget);
      renderer.render(scene, this.mirrorCamera);
    } finally {
      renderer.setRenderTarget(prevTarget, prevFace, prevMip);
      renderer.shadowMap.autoUpdate = prevShadowUpdate;
      renderer.shadowMap.needsUpdate = prevShadowNeedsUpdate;
      scene.matrixWorldAutoUpdate = prevWorldUpdate;
      if (fineVegetation) fineVegetation.visible = prevVegetationVisible!;
    }
  }

  /** Rotates a dial needle; `t` is 0..1 across the 259° sweep drawn in the cluster texture. */
  private setNeedle(pivot: THREE.Group, t: number): void {
    const a = Math.PI * 0.78 + THREE.MathUtils.clamp(t, 0, 1) * Math.PI * 1.44;
    pivot.rotation.z = -a;
  }

  /** Speedometer and tachometer follow the same telemetry as the HUD and engine audio. */
  public updateGauges(speedMs: number, dt: number, engineRpm: number): void {
    if (!this.group.visible) return;
    const kmh = Math.abs(speedMs) * 3.6;
    this.setNeedle(this.speedNeedle, kmh / 320);

    const rpm = THREE.MathUtils.clamp(engineRpm / 10000, 0, 1);
    this.shownRpm += (rpm - this.shownRpm) * Math.min(1, dt * 7);
    this.setNeedle(this.tachNeedle, this.shownRpm);
    this.setNeedle(this.boostNeedle, 0.3 + this.shownRpm * 0.5);
  }

  private buildHandOnRim(
    side: -1 | 1,
    wheelRadius: number,
    gloveMat: THREE.Material,
    stitchMat: THREE.Material,
    accentMat: THREE.Material,
    wristAnchor: THREE.Object3D
  ): void {
    // Place hands at 9:30 and 2:30 (~18° above horizontal) so they sit clearly inside the viewport
    const gripAngle = 0.3;
    const hx = side * Math.cos(gripAngle) * wheelRadius;
    const hy = Math.sin(gripAngle) * wheelRadius;

    const hand = new THREE.Group();
    hand.position.set(hx, hy, 0.01);
    hand.rotation.z = side * gripAngle;
    this.wheelPivot.add(hand);

    // Back of gloved hand / palm wrapping outer rim
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.064, 0.048), gloveMat);
    palm.position.set(side * 0.008, 0, 0.004);
    hand.add(palm);

    // Raised knuckle ridge for silhouette readability
    const knuckles = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.022, 0.022), stitchMat);
    knuckles.position.set(side * 0.012, 0.016, 0.022);
    hand.add(knuckles);

    // 4 curled fingers gripping around front of rim
    for (let i = 0; i < 4; i++) {
      const fy = 0.021 - i * 0.014;
      const finger = new THREE.Mesh(new THREE.CapsuleGeometry(0.0078, 0.024, 4, 8), gloveMat);
      finger.rotation.z = Math.PI / 2;
      finger.position.set(-side * 0.012, fy, -0.014);
      hand.add(finger);
    }

    // Thumb resting inward on top of rim/spoke
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.0088, 0.03, 4, 8), stitchMat);
    thumb.rotation.z = side * 0.85;
    thumb.position.set(-side * 0.02, 0.022, 0.018);
    hand.add(thumb);

    // Red motorsport glove wrist strap
    const strap = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.012, 0.038), accentMat);
    strap.position.set(side * 0.01, -0.026, 0.016);
    hand.add(strap);

    wristAnchor.position.set(side * 0.014, -0.042, 0.032);
    hand.add(wristAnchor);
  }

  private updateForearm(
    wrist: THREE.Object3D,
    shoulder: THREE.Vector3,
    forearmMesh: THREE.Mesh
  ): void {
    this.group.updateMatrixWorld(true);
    wrist.getWorldPosition(this.tmpWrist);
    this.group.worldToLocal(this.tmpWrist);

    this.tmpDir.subVectors(this.tmpWrist, shoulder);
    const len = this.tmpDir.length();
    if (len < 0.01) return;

    this.tmpMid.addVectors(shoulder, this.tmpWrist).multiplyScalar(0.5);
    forearmMesh.position.copy(this.tmpMid);
    forearmMesh.scale.set(1, len, 1);
    forearmMesh.quaternion.setFromUnitVectors(this.upVec, this.tmpDir.normalize());
  }

  public updateSteering(steerAngle: number, dt: number): void {
    // Map front-wheel steerAngle (±0.46 rad) to ~±63° of wheel rotation, so the hands stay on the rim
    // without an arm crossing the dials
    const targetWheel = steerAngle * 2.4;
    this.currentWheelAngle = THREE.MathUtils.lerp(
      this.currentWheelAngle,
      targetWheel,
      Math.min(1, dt * 16)
    );
    this.wheelPivot.rotation.z = this.currentWheelAngle;

    if (this.group.visible) {
      this.updateForearm(this.leftWrist, this.leftShoulder, this.leftForearm);
      this.updateForearm(this.rightWrist, this.rightShoulder, this.rightForearm);
    }
  }

  private createGaugeClusterTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 204;
    const ctx = c.getContext('2d')!;

    ctx.fillStyle = '#07090d';
    ctx.fillRect(0, 0, 512, 204);

    const drawDial = (
      cx: number,
      cy: number,
      r: number,
      label: string,
      marks: string[],
      redFrom: number
    ) => {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = '#12161d';
      ctx.fill();
      ctx.strokeStyle = '#6b7482';
      ctx.lineWidth = 3;
      ctx.stroke();

      const steps = (marks.length - 1) * 2;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const a = Math.PI * 0.78 + t * Math.PI * 1.44;
        const major = i % 2 === 0;
        ctx.strokeStyle = t >= redFrom ? '#ef4444' : '#f1f5f9';
        ctx.lineWidth = major ? 3 : 1.5;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * (r - (major ? 13 : 9)), cy + Math.sin(a) * (r - (major ? 13 : 9)));
        ctx.lineTo(cx + Math.cos(a) * (r - 4), cy + Math.sin(a) * (r - 4));
        ctx.stroke();
        if (major && marks[i / 2]) {
          ctx.fillStyle = t >= redFrom ? '#ef4444' : '#e2e8f0';
          ctx.font = `bold ${Math.round(r * 0.19)}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(marks[i / 2], cx + Math.cos(a) * (r - 25), cy + Math.sin(a) * (r - 25));
        }
      }

      ctx.fillStyle = '#94a3b8';
      ctx.font = `bold ${Math.round(r * 0.16)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, cx, cy + r * 0.5);
    };

    drawDial(88, 112, 72, 'km/h', ['0', '', '80', '', '160', '', '240', '', '320'], 2);
    drawDial(256, 102, 90, 'x1000 r/min', ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'], 0.79);
    drawDial(424, 112, 72, 'BOOST', ['-1', '0', '1', '2'], 0.84);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    return tex;
  }

  private createHeadUnitTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 96;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#0a0c10';
    ctx.fillRect(0, 0, 256, 96);
    ctx.fillStyle = '#04141a';
    ctx.fillRect(58, 10, 186, 40);
    ctx.strokeStyle = '#4b5563';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(30, 30, 17, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#1f2937';
    for (let i = 0; i < 6; i++) ctx.fillRect(12 + i * 40, 64, 32, 20);
    this.headUnitCtx = ctx;
    this.headUnitTexture = new THREE.CanvasTexture(c);
    this.headUnitTexture.colorSpace = THREE.SRGBColorSpace;
    return this.headUnitTexture;
  }

  /** Repaint the existing faceplate only on tuner changes, including while outside the car. */
  public setRadioStatus(status: RadioStatus): void {
    const key = `${status.enabled}:${status.state}:${status.preset}:${status.band}:${status.frequency}`;
    if (key === this.radioDisplayKey) return;
    this.radioDisplayKey = key;
    const ctx = this.headUnitCtx;
    const powered = status.enabled && status.state !== 'off';
    ctx.fillStyle = '#04141a';
    ctx.fillRect(58, 10, 186, 40);
    if (powered) {
      ctx.fillStyle = status.state === 'connecting' ? '#fbbf24' : '#2dd4bf';
      ctx.font = 'bold 22px monospace';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${status.band}  ${status.frequency}`, 68, 31, 166);
    }
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = powered && status.preset === i + 1 ? '#2dd4bf' : '#1f2937';
      ctx.fillRect(12 + i * 40, 64, 32, 20);
    }
    this.headUnitTexture.needsUpdate = true;
  }

  private createMfdTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 128;
    const ctx = c.getContext('2d')!;

    ctx.fillStyle = '#071426';
    ctx.fillRect(0, 0, 256, 128);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 3;
    ctx.strokeRect(4, 4, 248, 120);

    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 14px monospace';
    ctx.fillText('GT-R MFD  ATTESA E-TS', 14, 24);

    const bars = [
      { label: 'BOOST', val: 0.68, col: '#38bdf8' },
      { label: 'OIL  ', val: 0.54, col: '#22c55e' },
      { label: 'WATER', val: 0.48, col: '#22c55e' },
      { label: 'TORQ ', val: 0.32, col: '#f59e0b' },
    ];
    bars.forEach((b, idx) => {
      const y = 44 + idx * 20;
      ctx.fillStyle = '#cbd5e1';
      ctx.font = 'bold 12px monospace';
      ctx.fillText(b.label, 14, y + 10);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(72, y, 166, 11);
      ctx.fillStyle = b.col;
      ctx.fillRect(72, y, 166 * b.val, 11);
    });

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createGtrBadgeTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '900 34px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('GT', 64, 58);
    ctx.fillStyle = '#dc2626';
    ctx.font = '900 44px sans-serif';
    ctx.fillText('R', 64, 102);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }
}
