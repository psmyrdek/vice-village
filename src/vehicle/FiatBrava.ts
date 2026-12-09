import * as THREE from 'three';

export interface BravaLights {
  headlightLeft: THREE.SpotLight;
  headlightRight: THREE.SpotLight;
  headlightMats: THREE.MeshStandardMaterial[];
  tailLightMats: THREE.MeshStandardMaterial[];
  reverseLightMats: THREE.MeshStandardMaterial[];
}

export class FiatBrava {
  public readonly root = new THREE.Group();
  public readonly bodyGroup = new THREE.Group();
  public readonly frontLeftPivot = new THREE.Group();
  public readonly frontRightPivot = new THREE.Group();
  public readonly wheels: THREE.Object3D[] = [];
  public readonly lights: BravaLights;

  private hoodMesh!: THREE.Mesh;
  private frontBumperMesh!: THREE.Mesh;
  private paintMaterial!: THREE.MeshPhysicalMaterial;
  private headlightsOn = false;

  // Smoke particles for damage
  private smokeGroup = new THREE.Group();
  private smokeParticles: Array<{
    mesh: THREE.Mesh;
    vy: number;
    vx: number;
    vz: number;
    life: number;
    maxLife: number;
  }> = [];

  constructor() {
    this.root.add(this.bodyGroup);
    this.root.add(this.smokeGroup);
    this.lights = this.buildModel();
    this.setHeadlights(false);
  }

  /** California-style vanity plate: sunset gradient, low sun and a script town name, no numbers. */
  private createPlateTexture(): THREE.CanvasTexture {
    const W = 512;
    const H = 128;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;

    // Dusk sky fading into a warm horizon
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#1e1b4b');
    sky.addColorStop(0.45, '#be185d');
    sky.addColorStop(0.78, '#fb923c');
    sky.addColorStop(1, '#fde68a');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Setting sun with retro horizontal slits
    const sun = ctx.createLinearGradient(0, 30, 0, 118);
    sun.addColorStop(0, '#fef08a');
    sun.addColorStop(1, '#f97316');
    ctx.fillStyle = sun;
    ctx.beginPath();
    ctx.arc(W / 2, 96, 58, Math.PI, 0);
    ctx.fill();
    ctx.fillStyle = '#be185d';
    for (let i = 0; i < 4; i++) {
      ctx.fillRect(W / 2 - 60, 62 + i * 9, 120, 2 + i);
    }

    // Beskid ridge silhouette along the bottom
    ctx.fillStyle = '#1e1b4b';
    ctx.beginPath();
    ctx.moveTo(0, H);
    const ridge = [0, 104, 70, 88, 130, 100, 200, 82, 262, 98, 330, 86, 400, 102, 460, 90, 512, 100];
    for (let i = 0; i < ridge.length; i += 2) ctx.lineTo(ridge[i], ridge[i + 1]);
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fill();

    // Script town name
    ctx.font = 'italic 700 66px "Brush Script MT", "Snell Roundhand", "Segoe Script", cursive';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(30, 27, 75, 0.85)';
    ctx.lineWidth = 8;
    ctx.strokeText('Zarzecze', W / 2, 58);
    ctx.fillStyle = '#fff7ed';
    ctx.fillText('Zarzecze', W / 2, 58);

    // Embossed frame and bolt holes
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 6;
    ctx.strokeRect(5, 5, W - 10, H - 10);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.7)';
    for (const bx of [34, W - 34]) {
      ctx.beginPath();
      ctx.arc(bx, 22, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    return tex;
  }

  private createBadgeTexture(label: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 40;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, 160, 40);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'italic bold 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 80, 21);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createContactShadowTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 512;
    const ctx = canvas.getContext('2d')!;

    ctx.clearRect(0, 0, 256, 512);
    ctx.save();
    ctx.scale(1, 2);
    const grad = ctx.createRadialGradient(128, 128, 32, 128, 128, 122);
    grad.addColorStop(0.0, 'rgba(6, 10, 18, 0.72)');
    grad.addColorStop(0.55, 'rgba(6, 10, 18, 0.45)');
    grad.addColorStop(0.82, 'rgba(6, 10, 18, 0.14)');
    grad.addColorStop(1.0, 'rgba(6, 10, 18, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
    ctx.restore();

    const tex = new THREE.CanvasTexture(canvas);
    return tex;
  }

  /**
   * Extrudes a 2D (z, y) side-profile shape across the car's width (X axis).
   * Shape X maps to world +Z, Shape Y maps to world +Y, depth centers on X = 0.
   */
  private extrudeSideProfile(
    shape: THREE.Shape,
    depth: number,
    bevelThickness: number,
    bevelSize: number,
    bevelSegments: number,
    curveSegments = 16
  ): THREE.ExtrudeGeometry {
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: bevelThickness > 0 && bevelSize > 0,
      bevelThickness,
      bevelSize,
      bevelSegments,
      curveSegments,
      steps: 1,
    });
    geo.translate(0, 0, -depth / 2);
    geo.rotateY(-Math.PI / 2);
    return geo;
  }

  /**
   * Applies realistic automotive tumblehome (inward cabin taper toward the roof)
   * to a geometry oriented in car space (X = width, Y = height, Z = length).
   */
  private applyTumblehome(
    geo: THREE.BufferGeometry,
    yBase: number,
    yTop: number,
    taperAmount: number
  ): void {
    const pos = geo.attributes.position;
    const span = Math.max(0.001, yTop - yBase);
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const t = THREE.MathUtils.clamp((y - yBase) / span, 0, 1);
      const scaleX = 1 - taperAmount * Math.pow(t, 1.12);
      pos.setX(i, pos.getX(i) * scaleX);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  }

  private buildModel(): BravaLights {
    // === MATERIALS ===
    // Rich Cyan Blue Metallic paint (classic 1995-2001 Fiat Brava Azzurro / Cyan)
    this.paintMaterial = new THREE.MeshPhysicalMaterial({
      color: 0x00b4d8,
      metalness: 0.6,
      roughness: 0.24,
      clearcoat: 0.85,
      clearcoatRoughness: 0.15,
    });

    const darkTrimMat = new THREE.MeshStandardMaterial({
      color: 0x1a1f26,
      roughness: 0.78,
      metalness: 0.12,
    });

    const wheelWellMat = new THREE.MeshStandardMaterial({
      color: 0x0e1116,
      roughness: 0.95,
      metalness: 0.05,
    });

    const seamMat = new THREE.MeshStandardMaterial({
      color: 0x0b1620,
      roughness: 0.9,
      metalness: 0.1,
    });

    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x102130,
      metalness: 0.15,
      roughness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      transparent: true,
      opacity: 0.7,
    });

    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0xe8eef5,
      metalness: 0.92,
      roughness: 0.14,
    });

    const interiorMat = new THREE.MeshStandardMaterial({
      color: 0x252b34,
      roughness: 0.9,
      metalness: 0.05,
    });

    const seatFabricMat = new THREE.MeshStandardMaterial({
      color: 0x333c4a,
      roughness: 0.92,
      metalness: 0.02,
    });

    const headlightHousingMat = new THREE.MeshStandardMaterial({
      color: 0x1b222c,
      metalness: 0.45,
      roughness: 0.35,
    });

    const headlightMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      emissive: 0xfff3c4,
      emissiveIntensity: 0.15,
      roughness: 0.08,
      metalness: 0.25,
    });

    const indicatorMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xd97706,
      emissiveIntensity: 0.15,
      roughness: 0.22,
    });

    const tailLightMat = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      emissive: 0xef4444,
      emissiveIntensity: 0.25,
      roughness: 0.18,
    });

    const reverseLightMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      emissive: 0xffffff,
      emissiveIntensity: 0.0,
      roughness: 0.18,
    });

    // === 0. SOFT GROUND CONTACT SHADOW ===
    const shadowTex = this.createContactShadowTexture();
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(2.38, 4.68),
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      })
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.set(0, 0.025, 0.0);
    this.root.add(shadowPlane);

    // === 1. SCULPTED LOWER BODY SHELL (EXTRUDED SIDE PROFILE + WHEEL ARCHES) ===
    // Coordinate convention: Front = -Z, Rear = +Z, Left = -X, Right = +X
    // Wheelbase: front z = -1.30, rear z = +1.28, wheel center y = 0.34, radius = 0.34
    const bodyShape = new THREE.Shape();
    const archR = 0.445; // After 0.055 bevelSize, visible arch clearance radius is ~0.39m around 0.34m tire
    const archStart = Math.PI + 0.15;
    const archEnd = -0.15;

    // Start at front lower valance
    bodyShape.moveTo(-1.98, 0.31);
    bodyShape.lineTo(-1.74, 0.27);
    // Front wheel arch cutout
    bodyShape.absarc(-1.3, 0.34, archR, archStart, archEnd, true);
    // Lower rocker sill between wheels
    bodyShape.lineTo(0.84, 0.27);
    // Rear wheel arch cutout
    bodyShape.absarc(1.28, 0.34, archR, archStart, archEnd, true);
    // Rear lower overhang curving up into the tail
    bodyShape.lineTo(1.94, 0.32);
    bodyShape.quadraticCurveTo(2.03, 0.44, 2.02, 0.66);
    // Characteristic slightly raised Fiat Brava fastback tail
    bodyShape.quadraticCurveTo(2.01, 0.88, 1.94, 0.96);
    bodyShape.quadraticCurveTo(1.88, 1.0, 1.72, 0.99);
    // Rising beltline from front cowl to rear deck (traced rear -> front)
    bodyShape.lineTo(1.52, 0.96);
    bodyShape.quadraticCurveTo(0.6, 0.93, -0.78, 0.87);
    // Low aerodynamic wedge nose curving under the hood
    bodyShape.quadraticCurveTo(-1.42, 0.83, -1.94, 0.69);
    bodyShape.quadraticCurveTo(-2.03, 0.63, -2.02, 0.48);
    bodyShape.quadraticCurveTo(-2.02, 0.36, -1.98, 0.31);

    const lowerBodyGeo = this.extrudeSideProfile(bodyShape, 1.62, 0.08, 0.055, 3, 20);
    // Subtle shoulder taper on the upper side flanks so sides curve gently inward toward beltline
    this.applyTumblehome(lowerBodyGeo, 0.56, 1.04, 0.045);

    const lowerBody = new THREE.Mesh(lowerBodyGeo, this.paintMaterial);
    lowerBody.castShadow = true;
    lowerBody.receiveShadow = true;
    this.bodyGroup.add(lowerBody);

    // Dark underbody floor pan & inner wheel-well liners (prevents hollow gaps behind wheels)
    const underbody = new THREE.Mesh(
      new THREE.BoxGeometry(1.42, 0.26, 3.82),
      wheelWellMat
    );
    underbody.position.set(0, 0.36, -0.02);
    underbody.castShadow = true;
    this.bodyGroup.add(underbody);

    const wheelWellGeo = new THREE.CylinderGeometry(0.41, 0.41, 0.34, 18, 1, false, 0, Math.PI);
    wheelWellGeo.rotateZ(Math.PI / 2);
    for (const wz of [-1.3, 1.28]) {
      for (const side of [-1, 1]) {
        const liner = new THREE.Mesh(wheelWellGeo, wheelWellMat);
        liner.position.set(side * 0.72, 0.34, wz);
        this.bodyGroup.add(liner);
      }
    }

    // === 2. SCULPTED HOOD (SEPARATE MESH FOR DAMAGE DEFORMATION) ===
    // Arched hood cross-section in (x, y), extruded along Z
    const hoodShape = new THREE.Shape();
    hoodShape.moveTo(-0.76, -0.025);
    hoodShape.quadraticCurveTo(-0.74, 0.02, -0.52, 0.042);
    hoodShape.quadraticCurveTo(0, 0.068, 0.52, 0.042);
    hoodShape.quadraticCurveTo(0.74, 0.02, 0.76, -0.025);
    hoodShape.lineTo(0.72, -0.045);
    hoodShape.lineTo(-0.72, -0.045);
    hoodShape.closePath();

    const hoodGeo = new THREE.ExtrudeGeometry(hoodShape, {
      depth: 1.16,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.025,
      bevelSegments: 3,
      curveSegments: 14,
    });
    hoodGeo.translate(0, 0, -0.58);
    // Taper hood slightly narrower toward the front nose (-Z)
    const hoodPos = hoodGeo.attributes.position;
    for (let i = 0; i < hoodPos.count; i++) {
      const z = hoodPos.getZ(i);
      const t = THREE.MathUtils.clamp((-z + 0.58) / 1.16, 0, 1);
      hoodPos.setX(i, hoodPos.getX(i) * (1 - 0.07 * t));
    }
    hoodPos.needsUpdate = true;
    hoodGeo.computeVertexNormals();

    this.hoodMesh = new THREE.Mesh(hoodGeo, this.paintMaterial);
    this.hoodMesh.position.set(0, 0.87, -1.36);
    this.hoodMesh.rotation.x = 0.095;
    this.hoodMesh.castShadow = true;
    this.hoodMesh.receiveShadow = true;
    this.bodyGroup.add(this.hoodMesh);

    // === 3. SCULPTED CURVED FRONT BUMPER (SEPARATE MESH FOR DAMAGE DEFORMATION) ===
    // U-curved plan-view bumper profile in (x, z), extruded vertically
    const bumperPlan = new THREE.Shape();
    bumperPlan.moveTo(-0.88, 0.14);
    bumperPlan.quadraticCurveTo(-0.89, -0.04, -0.74, -0.1);
    bumperPlan.quadraticCurveTo(0, -0.18, 0.74, -0.1);
    bumperPlan.quadraticCurveTo(0.89, -0.04, 0.88, 0.14);
    bumperPlan.lineTo(0.74, 0.14);
    bumperPlan.quadraticCurveTo(0, 0.06, -0.74, 0.14);
    bumperPlan.closePath();

    const frontBumperGeo = new THREE.ExtrudeGeometry(bumperPlan, {
      depth: 0.25,
      bevelEnabled: true,
      bevelThickness: 0.045,
      bevelSize: 0.035,
      bevelSegments: 3,
      curveSegments: 16,
    });
    // ExtrudeGeometry extrudes along +Z; rotate so plan (x, y) lies in (x, z) and depth goes along Y
    frontBumperGeo.rotateX(Math.PI / 2);
    frontBumperGeo.translate(0, 0.125, 0);

    this.frontBumperMesh = new THREE.Mesh(frontBumperGeo, this.paintMaterial);
    this.frontBumperMesh.position.set(0, 0.43, -1.97);
    this.frontBumperMesh.castShadow = true;
    this.frontBumperMesh.receiveShadow = true;
    this.bodyGroup.add(this.frontBumperMesh);

    // Lower dark bumper air dam intake + horizontal grille slats (attached to frontBumperMesh)
    const lowerAirIntake = new THREE.Mesh(
      new THREE.BoxGeometry(1.12, 0.115, 0.06),
      darkTrimMat
    );
    lowerAirIntake.position.set(0, -0.085, -0.165);
    this.frontBumperMesh.add(lowerAirIntake);

    const intakeSlat = new THREE.Mesh(
      new THREE.BoxGeometry(1.08, 0.018, 0.075),
      wheelWellMat
    );
    intakeSlat.position.set(0, -0.085, -0.17);
    this.frontBumperMesh.add(intakeSlat);

    // Front fog lights recessed in dark bezels
    for (const side of [-1, 1]) {
      const fogBezel = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.085, 0.05),
        darkTrimMat
      );
      fogBezel.position.set(side * 0.66, -0.075, -0.13);
      fogBezel.rotation.y = side * -0.18;
      this.frontBumperMesh.add(fogBezel);

      const fogLens = new THREE.Mesh(
        new THREE.CylinderGeometry(0.034, 0.034, 0.04, 12),
        headlightMat
      );
      fogLens.rotation.x = Math.PI / 2;
      fogLens.scale.set(1.8, 1, 0.85);
      fogLens.position.set(side * 0.66, -0.075, -0.148);
      fogLens.rotation.y = side * -0.18;
      this.frontBumperMesh.add(fogLens);
    }

    // === 4. SCULPTED CURVED REAR BUMPER + EXHAUST ===
    const rearBumperPlan = new THREE.Shape();
    rearBumperPlan.moveTo(-0.88, -0.14);
    rearBumperPlan.quadraticCurveTo(-0.89, 0.03, -0.74, 0.09);
    rearBumperPlan.quadraticCurveTo(0, 0.16, 0.74, 0.09);
    rearBumperPlan.quadraticCurveTo(0.89, 0.03, 0.88, -0.14);
    rearBumperPlan.lineTo(0.74, -0.14);
    rearBumperPlan.quadraticCurveTo(0, -0.06, -0.74, -0.14);
    rearBumperPlan.closePath();

    const rearBumperGeo = new THREE.ExtrudeGeometry(rearBumperPlan, {
      depth: 0.27,
      bevelEnabled: true,
      bevelThickness: 0.045,
      bevelSize: 0.035,
      bevelSegments: 3,
      curveSegments: 16,
    });
    rearBumperGeo.rotateX(Math.PI / 2);
    rearBumperGeo.translate(0, 0.135, 0);

    const rearBumper = new THREE.Mesh(rearBumperGeo, this.paintMaterial);
    rearBumper.position.set(0, 0.45, 1.97);
    rearBumper.castShadow = true;
    rearBumper.receiveShadow = true;
    this.bodyGroup.add(rearBumper);

    // Black protective rear bumper strip
    const rearBumperStrip = new THREE.Mesh(
      new THREE.BoxGeometry(1.66, 0.055, 0.05),
      darkTrimMat
    );
    rearBumperStrip.position.set(0, 0.59, 2.125);
    this.bodyGroup.add(rearBumperStrip);

    // Chrome exhaust tip (left rear) with dark inner bore
    const exhaustOuter = new THREE.Mesh(
      new THREE.CylinderGeometry(0.042, 0.044, 0.24, 14),
      chromeMat
    );
    exhaustOuter.rotation.x = Math.PI / 2;
    exhaustOuter.position.set(-0.54, 0.25, 2.08);
    this.bodyGroup.add(exhaustOuter);

    const exhaustBore = new THREE.Mesh(
      new THREE.CylinderGeometry(0.032, 0.032, 0.04, 12),
      wheelWellMat
    );
    exhaustBore.rotation.x = Math.PI / 2;
    exhaustBore.position.set(-0.54, 0.25, 2.19);
    this.bodyGroup.add(exhaustBore);

    // === 5. TAPERED 5-DOOR LIFTBACK GREENHOUSE (WITH TUMBLEHOME!) ===
    const cabinShape = new THREE.Shape();
    cabinShape.moveTo(-0.82, 0.88);
    // Smoothly raked front windshield
    cabinShape.quadraticCurveTo(-0.56, 1.17, -0.22, 1.38);
    // Gently arched 5-door roof
    cabinShape.quadraticCurveTo(0.28, 1.43, 0.76, 1.38);
    // Characteristic sloped Fiat Brava fastback rear hatch
    cabinShape.quadraticCurveTo(1.24, 1.24, 1.68, 0.97);
    cabinShape.lineTo(-0.82, 0.88);

    const greenhouseGeo = this.extrudeSideProfile(cabinShape, 1.46, 0.045, 0.02, 2, 18);
    this.applyTumblehome(greenhouseGeo, 0.88, 1.41, 0.18);

    const greenhouseGlass = new THREE.Mesh(greenhouseGeo, glassMat);
    this.bodyGroup.add(greenhouseGlass);

    // Painted roof panel shell sitting flush atop the greenhouse
    const roofShape = new THREE.Shape();
    roofShape.moveTo(-0.24, 1.36);
    roofShape.quadraticCurveTo(0.28, 1.44, 0.8, 1.37);
    roofShape.lineTo(0.77, 1.33);
    roofShape.quadraticCurveTo(0.28, 1.39, -0.21, 1.32);
    roofShape.closePath();

    const roofGeo = this.extrudeSideProfile(roofShape, 1.44, 0.04, 0.02, 2, 14);
    this.applyTumblehome(roofGeo, 0.88, 1.41, 0.175);

    const roofPanel = new THREE.Mesh(roofGeo, this.paintMaterial);
    roofPanel.castShadow = true;
    roofPanel.receiveShadow = true;
    this.bodyGroup.add(roofPanel);

    // Helper for tumblehome half-width at a given Y height
    const cabinHalfX = (y: number): number => {
      const t = THREE.MathUtils.clamp((y - 0.88) / (1.41 - 0.88), 0, 1);
      return 0.775 * (1 - 0.18 * Math.pow(t, 1.12));
    };

    // Painted A-pillars, black B-pillars, rear door window divider, and sculpted C-pillars
    for (const side of [-1, 1]) {
      // A-pillar (painted cyan, follows windshield rake + tumblehome lean)
      const aPillar = new THREE.Mesh(
        new THREE.BoxGeometry(0.068, 0.065, 0.79),
        this.paintMaterial
      );
      aPillar.position.set(side * (cabinHalfX(1.14) + 0.005), 1.14, -0.52);
      aPillar.rotation.set(-0.68, side * 0.17, side * 0.24);
      this.bodyGroup.add(aPillar);

      // B-pillar (matte black vertical divider between front & rear doors)
      const bPillar = new THREE.Mesh(
        new THREE.BoxGeometry(0.04, 0.5, 0.115),
        darkTrimMat
      );
      bPillar.position.set(side * (cabinHalfX(1.14) + 0.006), 1.14, 0.06);
      bPillar.rotation.z = side * 0.25;
      this.bodyGroup.add(bPillar);

      // Thin black rear-door quarter glass divider (5-door Fiat Brava detail)
      const qDivider = new THREE.Mesh(
        new THREE.BoxGeometry(0.032, 0.42, 0.042),
        darkTrimMat
      );
      qDivider.position.set(side * (cabinHalfX(1.13) + 0.006), 1.13, 0.82);
      qDivider.rotation.z = side * 0.25;
      this.bodyGroup.add(qDivider);

      // Thick painted liftback C-pillar (sculpted along the fastback slope)
      const cPillarShape = new THREE.Shape();
      cPillarShape.moveTo(0.72, 1.38);
      cPillarShape.quadraticCurveTo(1.26, 1.24, 1.72, 0.96);
      cPillarShape.lineTo(1.12, 0.94);
      cPillarShape.quadraticCurveTo(1.06, 1.15, 0.98, 1.24);
      cPillarShape.lineTo(0.68, 1.35);
      cPillarShape.closePath();

      const cPillarGeo = this.extrudeSideProfile(cPillarShape, 0.08, 0.015, 0.01, 2, 12);
      // Position at outer edge of greenhouse and apply tumblehome
      cPillarGeo.translate(side * 0.74, 0, 0);
      this.applyTumblehome(cPillarGeo, 0.88, 1.41, 0.175);

      const cPillar = new THREE.Mesh(cPillarGeo, this.paintMaterial);
      cPillar.castShadow = true;
      this.bodyGroup.add(cPillar);

      // Subtle black window beltline weatherstrip
      const weatherstrip = new THREE.Mesh(
        new THREE.BoxGeometry(0.035, 0.026, 1.88),
        darkTrimMat
      );
      weatherstrip.position.set(side * 0.785, 0.915, 0.14);
      weatherstrip.rotation.x = -0.025;
      this.bodyGroup.add(weatherstrip);
    }

    // Subtle integrated rear hatch lip spoiler
    const lipSpoiler = new THREE.Mesh(
      new THREE.BoxGeometry(1.58, 0.055, 0.16),
      this.paintMaterial
    );
    lipSpoiler.position.set(0, 1.045, 1.94);
    lipSpoiler.rotation.x = 0.14;
    lipSpoiler.castShadow = true;
    this.bodyGroup.add(lipSpoiler);

    // High-mounted 3rd brake light inside top of rear hatch glass
    const thirdBrakeLight = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.032, 0.04),
      tailLightMat
    );
    thirdBrakeLight.position.set(0, 1.345, 0.84);
    this.bodyGroup.add(thirdBrakeLight);

    // Rear hatch wiper blade (resting horizontally on lower rear glass)
    const rearWiperPivot = new THREE.Mesh(
      new THREE.CylinderGeometry(0.018, 0.022, 0.03, 8),
      darkTrimMat
    );
    rearWiperPivot.rotation.x = Math.PI / 2;
    rearWiperPivot.position.set(0.0, 1.03, 1.64);
    this.bodyGroup.add(rearWiperPivot);

    const rearWiperArm = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.016, 0.018),
      darkTrimMat
    );
    rearWiperArm.position.set(0.19, 1.04, 1.63);
    rearWiperArm.rotation.z = 0.06;
    this.bodyGroup.add(rearWiperArm);

    // Front windshield wipers tucked at cowl
    for (const wx of [-0.32, 0.22]) {
      const wiper = new THREE.Mesh(
        new THREE.BoxGeometry(0.48, 0.016, 0.02),
        darkTrimMat
      );
      wiper.position.set(wx, 0.92, -0.82);
      wiper.rotation.z = 0.08;
      this.bodyGroup.add(wiper);
    }

    // Roof radio antenna (front-center roof mount, classic 90s Fiat style)
    const antennaBase = new THREE.Mesh(
      new THREE.CylinderGeometry(0.022, 0.028, 0.03, 8),
      darkTrimMat
    );
    antennaBase.position.set(0, 1.405, -0.14);
    this.bodyGroup.add(antennaBase);

    const antennaWhip = new THREE.Mesh(
      new THREE.CylinderGeometry(0.005, 0.009, 0.42, 6),
      darkTrimMat
    );
    antennaWhip.position.set(0, 1.58, -0.02);
    antennaWhip.rotation.x = 0.52;
    this.bodyGroup.add(antennaWhip);

    // === 6. DETAILED VISIBLE INTERIOR ===
    // Cabin floor / lower tub
    const interiorTub = new THREE.Mesh(
      new THREE.BoxGeometry(1.36, 0.28, 1.82),
      interiorMat
    );
    interiorTub.position.set(0, 0.84, 0.12);
    this.bodyGroup.add(interiorTub);

    // Sculpted dashboard + instrument binnacle hood
    const dashboard = new THREE.Mesh(
      new THREE.BoxGeometry(1.38, 0.2, 0.42),
      interiorMat
    );
    dashboard.position.set(0, 0.96, -0.58);
    this.bodyGroup.add(dashboard);

    const gaugeHood = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.16, 0.28, 12, 1, false, 0, Math.PI),
      darkTrimMat
    );
    gaugeHood.rotation.z = Math.PI / 2;
    gaugeHood.rotation.y = Math.PI / 2;
    gaugeHood.position.set(-0.36, 1.05, -0.55);
    this.bodyGroup.add(gaugeHood);

    // Steering wheel & column
    const steeringColumn = new THREE.Mesh(
      new THREE.CylinderGeometry(0.03, 0.035, 0.24, 8),
      darkTrimMat
    );
    steeringColumn.rotation.x = Math.PI / 2 - 0.35;
    steeringColumn.position.set(-0.36, 1.02, -0.49);
    this.bodyGroup.add(steeringColumn);

    const steeringWheel = new THREE.Mesh(
      new THREE.TorusGeometry(0.145, 0.02, 8, 16),
      darkTrimMat
    );
    steeringWheel.position.set(-0.36, 1.06, -0.4);
    steeringWheel.rotation.x = 0.35;
    this.bodyGroup.add(steeringWheel);

    // Center console
    const consoleMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.22, 0.16, 0.72),
      darkTrimMat
    );
    consoleMesh.position.set(0, 0.92, -0.2);
    this.bodyGroup.add(consoleMesh);

    // Two front bucket seats with headrests
    for (const sx of [-0.36, 0.36]) {
      const seatBack = new THREE.Mesh(
        new THREE.BoxGeometry(0.42, 0.44, 0.12),
        seatFabricMat
      );
      seatBack.position.set(sx, 1.04, 0.02);
      seatBack.rotation.x = -0.18;
      this.bodyGroup.add(seatBack);

      const headrest = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 0.15, 0.09),
        seatFabricMat
      );
      headrest.position.set(sx, 1.28, 0.06);
      headrest.rotation.x = -0.12;
      this.bodyGroup.add(headrest);
    }

    // Rear bench seat + headrests + parcel shelf
    const rearBench = new THREE.Mesh(
      new THREE.BoxGeometry(1.22, 0.38, 0.14),
      seatFabricMat
    );
    rearBench.position.set(0, 1.02, 0.72);
    rearBench.rotation.x = -0.2;
    this.bodyGroup.add(rearBench);

    for (const rx of [-0.34, 0.34]) {
      const rearHeadrest = new THREE.Mesh(
        new THREE.BoxGeometry(0.21, 0.13, 0.08),
        seatFabricMat
      );
      rearHeadrest.position.set(rx, 1.23, 0.76);
      this.bodyGroup.add(rearHeadrest);
    }

    const parcelShelf = new THREE.Mesh(
      new THREE.BoxGeometry(1.24, 0.04, 0.48),
      interiorMat
    );
    parcelShelf.position.set(0, 1.0, 1.04);
    this.bodyGroup.add(parcelShelf);

    // Interior center rearview mirror
    const rearviewMirror = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 0.05, 0.03),
      darkTrimMat
    );
    rearviewMirror.position.set(0, 1.3, -0.32);
    this.bodyGroup.add(rearviewMirror);

    // === 7. FRONT STYLING: GRILLE, 5 SLANTED FIAT BARS, ALMOND HEADLIGHTS ===
    // Sleek narrow dark front grille
    const grilleHousing = new THREE.Mesh(
      new THREE.BoxGeometry(0.82, 0.115, 0.07),
      darkTrimMat
    );
    grilleHousing.position.set(0, 0.675, -2.06);
    this.bodyGroup.add(grilleHousing);

    // Iconic 1990s Fiat 5 slanted silver bars (/////) centered in the grille
    const badgeBacking = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.075, 0.02),
      wheelWellMat
    );
    badgeBacking.position.set(0, 0.675, -2.094);
    this.bodyGroup.add(badgeBacking);

    for (let i = -2; i <= 2; i++) {
      const bar = new THREE.Mesh(
        new THREE.BoxGeometry(0.016, 0.062, 0.018),
        chromeMat
      );
      bar.position.set(i * 0.038, 0.675, -2.104);
      bar.rotation.z = -0.34;
      this.bodyGroup.add(bar);
    }

    // Wrap-around recessed almond headlights + corner amber indicators
    for (const side of [-1, 1]) {
      const hlGroup = new THREE.Group();
      hlGroup.position.set(side * 0.61, 0.675, -2.03);
      hlGroup.rotation.y = side * -0.17;
      this.bodyGroup.add(hlGroup);

      const hlHousing = new THREE.Mesh(
        new THREE.BoxGeometry(0.38, 0.145, 0.11),
        headlightHousingMat
      );
      hlGroup.add(hlHousing);

      // Almond-shaped bright lens protruding cleanly from housing
      const hlLens = new THREE.Mesh(
        new THREE.SphereGeometry(0.18, 16, 10),
        headlightMat
      );
      hlLens.scale.set(1.02, 0.36, 0.28);
      hlLens.position.set(0, 0, -0.025);
      hlGroup.add(hlLens);

      // Corner amber turn signal wrapping onto the fender
      const cornerInd = new THREE.Mesh(
        new THREE.SphereGeometry(0.09, 12, 8),
        indicatorMat
      );
      cornerInd.scale.set(0.75, 0.68, 0.95);
      cornerInd.position.set(side * 0.835, 0.67, -1.94);
      this.bodyGroup.add(cornerInd);
    }

    // === 8. ICONIC REAR STYLING: 3-ELEMENT OVAL BRAVA TAIL LIGHT PODS ===
    // Signature 1995-2001 Fiat Brava feature: 3 separate horizontal oval pods per side recessed into body fascia!
    for (const side of [-1, 1]) {
      const podConfigs: Array<{ ox: number; oy: number; oz: number; mat: THREE.MeshStandardMaterial }> = [
        { ox: 0.38, oy: 0.865, oz: 2.045, mat: reverseLightMat }, // Inner: reverse / indicator
        { ox: 0.57, oy: 0.865, oz: 2.04, mat: tailLightMat },     // Middle: brake / tail
        { ox: 0.75, oy: 0.86, oz: 2.025, mat: tailLightMat },     // Outer: tail / brake
      ];

      for (const cfg of podConfigs) {
        const podGroup = new THREE.Group();
        podGroup.position.set(side * cfg.ox, cfg.oy, cfg.oz);
        podGroup.rotation.y = side * 0.1;
        this.bodyGroup.add(podGroup);

        // Dark rubber recessed surround
        const surround = new THREE.Mesh(
          new THREE.SphereGeometry(0.088, 16, 10),
          darkTrimMat
        );
        surround.scale.set(0.95, 0.56, 0.36);
        podGroup.add(surround);

        // Sculpted oval lens protruding slightly from rubber surround
        const lens = new THREE.Mesh(
          new THREE.SphereGeometry(0.078, 16, 10),
          cfg.mat
        );
        lens.scale.set(0.92, 0.48, 0.38);
        lens.position.set(0, 0, 0.012);
        podGroup.add(lens);
      }
    }

    // Small rear Fiat 5-bar emblem centered on hatch
    const rearBadgeBack = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.052, 0.016),
      wheelWellMat
    );
    rearBadgeBack.position.set(0, 0.74, 2.075);
    this.bodyGroup.add(rearBadgeBack);

    for (let i = -2; i <= 2; i++) {
      const rBar = new THREE.Mesh(
        new THREE.BoxGeometry(0.011, 0.042, 0.015),
        chromeMat
      );
      rBar.position.set(i * 0.025, 0.74, 2.082);
      rBar.rotation.z = -0.34;
      this.bodyGroup.add(rBar);
    }

    // Small "BRAVA" silver badge on right side of hatch
    const bravaBadgeTex = this.createBadgeTexture('BRAVA');
    const bravaBadge = new THREE.Mesh(
      new THREE.PlaneGeometry(0.24, 0.06),
      new THREE.MeshStandardMaterial({
        map: bravaBadgeTex,
        transparent: true,
        metalness: 0.75,
        roughness: 0.25,
      })
    );
    bravaBadge.position.set(0.58, 0.73, 2.082);
    this.bodyGroup.add(bravaBadge);

    // Recessed rear license plate pocket
    const platePocket = new THREE.Mesh(
      new THREE.BoxGeometry(0.64, 0.17, 0.04),
      darkTrimMat
    );
    platePocket.position.set(0, 0.54, 2.13);
    this.bodyGroup.add(platePocket);

    // === 9. LICENSE PLATES (California-style vanity plate, no numbers) ===
    const plateTex = this.createPlateTexture();
    const plateMat = new THREE.MeshStandardMaterial({
      map: plateTex,
      roughness: 0.38,
    });

    // Front plate mounted on frontBumperMesh so it tilts with bumper damage
    const frontPlateHolder = new THREE.Mesh(
      new THREE.BoxGeometry(0.56, 0.145, 0.02),
      darkTrimMat
    );
    frontPlateHolder.position.set(0, 0.025, -0.185);
    this.frontBumperMesh.add(frontPlateHolder);

    const frontPlate = new THREE.Mesh(new THREE.PlaneGeometry(0.54, 0.13), plateMat);
    frontPlate.position.set(0, 0.025, -0.197);
    frontPlate.rotation.y = Math.PI;
    this.frontBumperMesh.add(frontPlate);

    const rearPlate = new THREE.Mesh(new THREE.PlaneGeometry(0.54, 0.13), plateMat);
    rearPlate.position.set(0, 0.54, 2.153);
    this.bodyGroup.add(rearPlate);

    // === 10. SIDE DETAILS: RUB STRIPS, 4 DOOR HANDLES, SEAMS, MIRRORS, REPEATERS, FUEL FLAP ===
    for (const side of [-1, 1]) {
      // Classic black side rub strip (listwa boczna)
      const rubStrip = new THREE.Mesh(
        new THREE.BoxGeometry(0.032, 0.06, 1.66),
        darkTrimMat
      );
      rubStrip.position.set(side * 0.895, 0.54, -0.01);
      this.bodyGroup.add(rubStrip);

      // 4 sculpted door handles (front & rear - 5 door!)
      for (const hz of [-0.12, 0.68]) {
        const handleRecess = new THREE.Mesh(
          new THREE.BoxGeometry(0.02, 0.052, 0.155),
          seamMat
        );
        handleRecess.position.set(side * 0.878, 0.79, hz);
        this.bodyGroup.add(handleRecess);

        const handleGrip = new THREE.Mesh(
          new THREE.BoxGeometry(0.036, 0.032, 0.13),
          darkTrimMat
        );
        handleGrip.position.set(side * 0.892, 0.795, hz);
        this.bodyGroup.add(handleGrip);
      }

      // Subtle door seam lines (front edge, B-pillar seam, rear door edge)
      for (const sz of [-0.74, 0.06, 0.84]) {
        const seam = new THREE.Mesh(
          new THREE.BoxGeometry(0.012, 0.56, 0.01),
          seamMat
        );
        seam.position.set(side * 0.885, 0.6, sz);
        this.bodyGroup.add(seam);
      }

      // Aerodynamic painted wing mirrors with dark stalk & reflective glass
      const mirrorMount = new THREE.Mesh(
        new THREE.BoxGeometry(0.04, 0.085, 0.1),
        darkTrimMat
      );
      mirrorMount.position.set(side * 0.81, 0.94, -0.62);
      this.bodyGroup.add(mirrorMount);

      const mirrorStalk = new THREE.Mesh(
        new THREE.BoxGeometry(0.11, 0.036, 0.055),
        darkTrimMat
      );
      mirrorStalk.position.set(side * 0.88, 0.955, -0.63);
      this.bodyGroup.add(mirrorStalk);

      const mirrorHousing = new THREE.Mesh(
        new THREE.SphereGeometry(0.085, 14, 10),
        this.paintMaterial
      );
      mirrorHousing.scale.set(1.15, 0.68, 0.78);
      mirrorHousing.position.set(side * 0.96, 0.98, -0.63);
      mirrorHousing.castShadow = true;
      this.bodyGroup.add(mirrorHousing);

      const mirrorGlass = new THREE.Mesh(
        new THREE.PlaneGeometry(0.135, 0.085),
        chromeMat
      );
      mirrorGlass.position.set(side * 0.96, 0.98, -0.562);
      this.bodyGroup.add(mirrorGlass);

      // Side fender amber repeater blinker
      const repeater = new THREE.Mesh(
        new THREE.SphereGeometry(0.028, 10, 8),
        indicatorMat
      );
      repeater.scale.set(0.45, 0.55, 1.35);
      repeater.position.set(side * 0.892, 0.69, -0.86);
      this.bodyGroup.add(repeater);
    }

    // Fuel filler flap on right rear fender (+X)
    const fuelFlap = new THREE.Mesh(
      new THREE.RingGeometry(0.068, 0.075, 16),
      seamMat
    );
    fuelFlap.rotation.y = Math.PI / 2;
    fuelFlap.position.set(0.888, 0.79, 1.48);
    this.bodyGroup.add(fuelFlap);

    // === 11. UPGRADED WHEELS (4x WITH ROUNDED TIRES, 5-SPOKE ALLOYS & BRAKES) ===
    const wheelPositions: Array<{ x: number; z: number; front: boolean; left: boolean }> = [
      { x: -0.86, z: -1.3, front: true, left: true },
      { x: 0.86, z: -1.3, front: true, left: false },
      { x: -0.86, z: 1.28, front: false, left: true },
      { x: 0.86, z: 1.28, front: false, left: false },
    ];

    for (const wp of wheelPositions) {
      const wheelMesh = this.createWheelMesh(wp.left);
      if (wp.front) {
        const pivot = wp.left ? this.frontLeftPivot : this.frontRightPivot;
        pivot.position.set(wp.x, 0.34, wp.z);
        pivot.add(wheelMesh);
        this.root.add(pivot);
      } else {
        wheelMesh.position.set(wp.x, 0.34, wp.z);
        this.root.add(wheelMesh);
      }
      this.wheels.push(wheelMesh);
    }

    // === 12. FUNCTIONAL HEADLIGHT SPOTLIGHTS ===
    const makeSpot = (x: number): THREE.SpotLight => {
      const spot = new THREE.SpotLight(0xfff5d6, 0, 58, Math.PI / 4.2, 0.48, 1.3);
      spot.position.set(x, 0.72, -2.05);
      const target = new THREE.Object3D();
      target.position.set(x * 0.7, 0.1, -18);
      this.bodyGroup.add(target);
      spot.target = target;
      this.bodyGroup.add(spot);
      return spot;
    };

    const headlightLeft = makeSpot(-0.62);
    const headlightRight = makeSpot(0.62);

    return {
      headlightLeft,
      headlightRight,
      headlightMats: [headlightMat],
      tailLightMats: [tailLightMat],
      reverseLightMats: [reverseLightMat],
    };
  }

  private createWheelMesh(isLeft: boolean): THREE.Group {
    const group = new THREE.Group();
    const outSign = isLeft ? -1 : 1;

    const tireMat = new THREE.MeshStandardMaterial({
      color: 0x161a20,
      roughness: 0.86,
      metalness: 0.05,
    });
    const alloyMat = new THREE.MeshStandardMaterial({
      color: 0xdbe3ec,
      metalness: 0.84,
      roughness: 0.2,
    });
    const innerBarrelMat = new THREE.MeshStandardMaterial({
      color: 0x1e242c,
      metalness: 0.4,
      roughness: 0.6,
    });
    const rotorMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      metalness: 0.85,
      roughness: 0.35,
    });
    const caliperMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      metalness: 0.5,
      roughness: 0.45,
    });

    // Rounded-shoulder pneumatic tire profile via LatheGeometry (radius 0.34, width 0.24)
    const tirePoints: THREE.Vector2[] = [
      new THREE.Vector2(0.205, -0.105),
      new THREE.Vector2(0.245, -0.12),
      new THREE.Vector2(0.312, -0.12),
      new THREE.Vector2(0.338, -0.095),
      new THREE.Vector2(0.34, -0.05),
      new THREE.Vector2(0.34, 0.05),
      new THREE.Vector2(0.338, 0.095),
      new THREE.Vector2(0.312, 0.12),
      new THREE.Vector2(0.245, 0.12),
      new THREE.Vector2(0.205, 0.105),
    ];
    const tireGeo = new THREE.LatheGeometry(tirePoints, 24);
    tireGeo.rotateZ(Math.PI / 2);
    const tire = new THREE.Mesh(tireGeo, tireMat);
    tire.castShadow = true;
    group.add(tire);

    // Dark recessed inner wheel barrel (creates deep-dish depth behind spokes)
    const barrel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.205, 0.205, 0.2, 20),
      innerBarrelMat
    );
    barrel.rotation.z = Math.PI / 2;
    group.add(barrel);

    // Polished outer alloy rim lip ring
    const rimLip = new THREE.Mesh(
      new THREE.TorusGeometry(0.205, 0.018, 10, 24),
      alloyMat
    );
    rimLip.rotation.y = Math.PI / 2;
    rimLip.position.x = outSign * 0.104;
    group.add(rimLip);

    // Visible metallic brake disc rotor & caliper behind spokes
    const brakeDisc = new THREE.Mesh(
      new THREE.CylinderGeometry(0.155, 0.155, 0.022, 18),
      rotorMat
    );
    brakeDisc.rotation.z = Math.PI / 2;
    brakeDisc.position.x = outSign * 0.02;
    group.add(brakeDisc);

    const caliper = new THREE.Mesh(
      new THREE.BoxGeometry(0.055, 0.09, 0.065),
      caliperMat
    );
    caliper.position.set(outSign * 0.025, 0.05, 0.125);
    group.add(caliper);

    // Central alloy hub boss + dark Fiat center cap
    const hubBoss = new THREE.Mesh(
      new THREE.CylinderGeometry(0.058, 0.064, 0.05, 14),
      alloyMat
    );
    hubBoss.rotation.z = Math.PI / 2;
    hubBoss.position.x = outSign * 0.088;
    group.add(hubBoss);

    const centerCap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.032, 0.032, 0.015, 12),
      innerBarrelMat
    );
    centerCap.rotation.z = Math.PI / 2;
    centerCap.position.x = outSign * 0.112;
    group.add(centerCap);

    // 5 sculpted silver Fiat alloy spokes radiating from hub to rim lip
    for (let i = 0; i < 5; i++) {
      const angle = (i / 5) * Math.PI * 2;
      const spoke = new THREE.Mesh(
        new THREE.BoxGeometry(0.028, 0.044, 0.155),
        alloyMat
      );
      spoke.position.set(
        outSign * 0.094,
        Math.sin(angle) * 0.12,
        Math.cos(angle) * 0.12
      );
      spoke.rotation.x = -angle;
      group.add(spoke);

      // Tiny lug bolt near hub
      const lug = new THREE.Mesh(
        new THREE.CylinderGeometry(0.008, 0.008, 0.016, 6),
        rotorMat
      );
      lug.rotation.z = Math.PI / 2;
      lug.position.set(
        outSign * 0.11,
        Math.sin(angle + 0.3) * 0.044,
        Math.cos(angle + 0.3) * 0.044
      );
      group.add(lug);
    }

    return group;
  }

  public setHeadlights(on: boolean): void {
    this.headlightsOn = on;
    const intensity = on ? 65 : 0;
    this.lights.headlightLeft.intensity = intensity;
    this.lights.headlightRight.intensity = intensity;
    for (const m of this.lights.headlightMats) {
      m.emissiveIntensity = on ? 2.4 : 0.15;
    }
  }

  public areHeadlightsOn(): boolean {
    return this.headlightsOn;
  }

  public updateVisuals(
    dt: number,
    speed: number,
    steerAngle: number,
    braking: boolean,
    reversing: boolean,
    lateralG: number,
    accelG: number,
    health: number
  ): void {
    // Steer front wheels
    this.frontLeftPivot.rotation.y = steerAngle;
    this.frontRightPivot.rotation.y = steerAngle;

    // Spin all wheels based on forward speed
    const wheelRadius = 0.34;
    const spinDelta = -(speed * dt) / wheelRadius;
    for (const w of this.wheels) {
      w.rotation.x += spinDelta;
    }

    // GTA-style suspension roll & pitch
    const targetRoll = THREE.MathUtils.clamp(-lateralG * 0.032, -0.09, 0.09);
    const targetPitch = THREE.MathUtils.clamp(accelG * 0.015, -0.05, 0.05);
    this.bodyGroup.rotation.z = THREE.MathUtils.lerp(this.bodyGroup.rotation.z, targetRoll, Math.min(1, dt * 8));
    this.bodyGroup.rotation.x = THREE.MathUtils.lerp(this.bodyGroup.rotation.x, targetPitch, Math.min(1, dt * 8));

    // Brake & tail lights
    const tailIntensity = braking ? 2.8 : this.headlightsOn ? 1.1 : 0.25;
    for (const m of this.lights.tailLightMats) {
      m.emissiveIntensity = tailIntensity;
    }
    for (const m of this.lights.reverseLightMats) {
      m.emissiveIntensity = reversing ? 2.2 : 0.0;
    }

    // Visual damage deformation on hood & front bumper
    const dmg = 1 - health / 100;
    this.hoodMesh.rotation.x = 0.095 - dmg * 0.14;
    this.frontBumperMesh.rotation.z = dmg * 0.06;

    // Engine smoke when damaged
    this.updateDamageSmoke(dt, health);
  }

  private updateDamageSmoke(dt: number, health: number): void {
    if (health < 60 && Math.random() < (60 - health) * 0.012) {
      const dark = health < 28 ? 0x1e293b : 0x94a3b8;
      const mat = new THREE.MeshBasicMaterial({
        color: dark,
        transparent: true,
        opacity: 0.55,
      });
      const mesh = new THREE.Mesh(new THREE.DodecahedronGeometry(0.18, 0), mat);
      mesh.position.set((Math.random() - 0.5) * 0.5, 1.0, -1.65);
      this.smokeGroup.add(mesh);
      this.smokeParticles.push({
        mesh,
        vy: 1.4 + Math.random() * 1.1,
        vx: (Math.random() - 0.5) * 0.5,
        vz: 0.6 + Math.random() * 0.6,
        life: 0,
        maxLife: 0.9 + Math.random() * 0.5,
      });
    }

    for (let i = this.smokeParticles.length - 1; i >= 0; i--) {
      const p = this.smokeParticles[i];
      p.life += dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.z += p.vz * dt;
      const s = 1 + p.life * 2.2;
      p.mesh.scale.setScalar(s);
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(
        0,
        0.55 * (1 - p.life / p.maxLife)
      );
      if (p.life >= p.maxLife) {
        this.smokeGroup.remove(p.mesh);
        p.mesh.geometry.dispose();
        (p.mesh.material as THREE.Material).dispose();
        this.smokeParticles.splice(i, 1);
      }
    }
  }
}
