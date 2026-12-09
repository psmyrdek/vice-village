import * as THREE from 'three';
import type { RadioStatus } from '../audio/AudioManager';
import { extractSkylineDoorMirrorGeometry } from './skylineMirrorGeometry';
import { assetUrl } from '../assetUrl';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { SkylineInterior, SKYLINE_DRIVER_X } from './NissanSkylineInterior';

export interface SkylineLights {
  headlightLeft: THREE.SpotLight;
  headlightRight: THREE.SpotLight;
  headlightMats: THREE.MeshStandardMaterial[];
  tailLightMats: THREE.MeshStandardMaterial[];
  reverseLightMats: THREE.MeshStandardMaterial[];
}

export class NissanSkyline {
  public readonly root = new THREE.Group();
  public readonly bodyGroup = new THREE.Group();
  public readonly frontLeftPivot = new THREE.Group();
  public readonly frontRightPivot = new THREE.Group();
  public readonly wheels: THREE.Object3D[] = [];
  public readonly lights: SkylineLights;

  private headlightsOn = false;
  private interiorViewActive = false;
  private wheelRadius = 0.328;
  private readonly interior = new SkylineInterior();
  private readonly cabinGlassMeshes: THREE.Mesh[] = [];
  /** Driver's eye and look target in body-local space (left-hand drive seat). */
  public readonly interiorEyeLocal = new THREE.Vector3(SKYLINE_DRIVER_X, 1.12, 0.2);
  public readonly interiorLookLocal = new THREE.Vector3(SKYLINE_DRIVER_X, -0.98, -24);
  /** Smoothed driver head turn into the corner: + = right (body-local +X), -1..1 at full lock. */
  private headTurn = 0;

  constructor(renderer?: THREE.WebGLRenderer) {
    this.root.add(this.bodyGroup);
    this.bodyGroup.add(this.interior.group);
    this.addContactShadow();
    this.lights = this.setupLights();
    this.setHeadlights(false);

    const envMap = renderer ? this.createEnvMap(renderer) : null;
    this.loadModel(envMap);
  }

  /**
   * Builds a high-contrast outdoor sky / horizon / ground PMREM reflection map.
   * The crisp horizon line and sun highlight give metallic car paint and glass
   * realistic lacquer reflections instead of a flat indoor-studio / plastic look.
   */
  private createEnvMap(renderer: THREE.WebGLRenderer): THREE.Texture {
    const W = 512;
    const H = 256;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;

    // Upper hemisphere: natural muted sky (avoids blinding plastic glare on clearcoat)
    const sky = ctx.createLinearGradient(0, 0, 0, H * 0.52);
    sky.addColorStop(0.0, '#1e3a5f');
    sky.addColorStop(0.5, '#4b749f');
    sky.addColorStop(0.88, '#9ab5cc');
    sky.addColorStop(1.0, '#bccad6');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H * 0.52);

    // Subtle soft cloud bands
    ctx.fillStyle = 'rgba(235, 242, 248, 0.18)';
    for (const [cx, cy, rx, ry] of [
      [110, 62, 68, 12],
      [270, 48, 84, 14],
      [420, 74, 72, 11],
      [195, 92, 56, 9],
    ]) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Soft sun highlight
    const sunGrad = ctx.createRadialGradient(148, 56, 2, 148, 56, 30);
    sunGrad.addColorStop(0.0, 'rgba(255, 250, 232, 0.7)');
    sunGrad.addColorStop(0.4, 'rgba(255, 246, 214, 0.25)');
    sunGrad.addColorStop(1.0, 'rgba(255, 246, 214, 0.0)');
    ctx.fillStyle = sunGrad;
    ctx.fillRect(108, 16, 80, 80);

    // Lower hemisphere: dark asphalt & Beskid foliage
    const ground = ctx.createLinearGradient(0, H * 0.5, 0, H);
    ground.addColorStop(0.0, '#2c3a2e');
    ground.addColorStop(0.2, '#1d261f');
    ground.addColorStop(0.6, '#14181c');
    ground.addColorStop(1.0, '#0b0e11');
    ctx.fillStyle = ground;
    ctx.fillRect(0, H * 0.5, W, H * 0.5);

    const equirect = new THREE.CanvasTexture(canvas);
    equirect.mapping = THREE.EquirectangularReflectionMapping;
    equirect.colorSpace = THREE.SRGBColorSpace;

    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const envRT = pmrem.fromEquirectangular(equirect);
    equirect.dispose();
    pmrem.dispose();
    return envRT.texture;
  }

  private createContactShadowTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 512;
    const ctx = canvas.getContext('2d')!;

    ctx.clearRect(0, 0, 256, 512);
    // Ambient occlusion under the floorpan: a blurred car-shaped slab, darkest between the
    // wheels, so the body reads as sitting on the road even when the sun shadow falls elsewhere
    // The plane is larger than the car (3.6 x 6.8 m) so the soft edge spills out past the sills
    // and bumpers; a slab that stops at the body outline is completely hidden by the body.
    ctx.fillStyle = 'rgb(4, 6, 10)';
    ctx.filter = 'blur(22px)';
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.roundRect(48, 66, 160, 380, 44);
    ctx.fill();
    ctx.filter = 'blur(10px)';
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.roundRect(62, 82, 132, 348, 28);
    ctx.fill();
    ctx.filter = 'none';
    ctx.globalAlpha = 1;

    return new THREE.CanvasTexture(canvas);
  }

  private addContactShadow(): void {
    const shadowTex = this.createContactShadowTexture();
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(3.6, 6.8),
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      })
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.set(0, 0.025, 0);
    this.root.add(shadowPlane);
  }

  private setupLights(): SkylineLights {
    const reverseLightMat = new THREE.MeshStandardMaterial({
      color: 0xdbe4ee,
      emissive: 0xffffff,
      emissiveIntensity: 0.0,
      roughness: 0.16,
      metalness: 0.1,
    });

    // Reverse light lenses fitted flush into the two rear bumper cutouts
    for (const side of [-1, 1]) {
      const rev = new THREE.Mesh(
        new THREE.BoxGeometry(0.146, 0.064, 0.022),
        reverseLightMat
      );
      rev.position.set(side * 0.238, 0.535, 2.295);
      this.bodyGroup.add(rev);
    }

    // Functional road-illuminating SpotLight beams
    const makeSpot = (x: number): THREE.SpotLight => {
      const spot = new THREE.SpotLight(0xeef6ff, 0, 58, Math.PI / 4.8, 0.52, 1.3);
      spot.position.set(x, 0.66, -2.18);
      const target = new THREE.Object3D();
      target.position.set(x * 0.7, 0.1, -20);
      this.bodyGroup.add(target);
      spot.target = target;
      this.bodyGroup.add(spot);
      return spot;
    };

    return {
      headlightLeft: makeSpot(-0.56),
      headlightRight: makeSpot(0.56),
      headlightMats: [],
      tailLightMats: [],
      reverseLightMats: [reverseLightMat],
    };
  }

  private loadModel(envMap: THREE.Texture | null): void {
    const loader = new GLTFLoader();
    loader.load(
      assetUrl('models/nissan-skyline-r34.glb'),
      (gltf) => {
        const scene = gltf.scene;
        // Center X/Z slightly and ensure tires rest cleanly at y = 0
        scene.updateMatrixWorld(true);
        const totalBox = new THREE.Box3().setFromObject(scene);
        const center = totalBox.getCenter(new THREE.Vector3());
        scene.position.x -= center.x;
        scene.position.z -= center.z;
        scene.position.y -= totalBox.min.y;
        scene.updateMatrixWorld(true);

        // Tune PBR materials for outdoor Three.js lighting + shadows
        scene.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          obj.castShadow = true;
          obj.receiveShadow = true;

          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (!(mat instanceof THREE.MeshStandardMaterial)) continue;

            if (envMap) {
              mat.envMap = envMap;
              mat.envMapIntensity = 0.45;
            }

            if (mat.name === 'paint-0') {
              // Grounded satin-metallic Bayside Blue automotive paint (matches scene sun & shadows)
              mat.color.setHex(0x123c8c);
              mat.metalness = 0.42;
              mat.roughness = 0.34;
              if (mat instanceof THREE.MeshPhysicalMaterial) {
                mat.clearcoat = 0.28;
                mat.clearcoatRoughness = 0.26;
                mat.reflectivity = 0.55;
              }
              mat.envMapIntensity = 0.55;
            } else if (mat.name === 'glass-0') {
              // Headlight outer glass lens (disable expensive transmission pass)
              if (mat instanceof THREE.MeshPhysicalMaterial) {
                mat.transmission = 0;
                mat.clearcoat = 0.2;
              }
              mat.transparent = true;
              mat.opacity = 0.36;
              mat.roughness = 0.16;
              mat.metalness = 0.12;
              mat.emissive.setHex(0xdbeafe);
              mat.emissiveIntensity = this.headlightsOn ? 1.4 : 0.08;
              this.lights.headlightMats.push(mat);
            } else if (mat.name === 'glass-1') {
              // Deeply tinted opaque cabin windows (hides empty interior shell without plastic sheen)
              if (mat instanceof THREE.MeshPhysicalMaterial) {
                mat.transmission = 0;
                mat.clearcoat = 0.35;
                mat.clearcoatRoughness = 0.14;
              }
              mat.transparent = false;
              mat.opacity = 1.0;
              mat.depthWrite = true;
              mat.color.setHex(0x0b121c);
              mat.roughness = 0.16;
              mat.metalness = 0.18;
              mat.envMapIntensity = 0.65;
              mat.needsUpdate = true;
              this.cabinGlassMeshes.push(obj);
              obj.visible = !this.interiorViewActive;
            } else if (mat.name === 'Material.009') {
              // Iconic R34 quad round taillights
              mat.emissive.setHex(0xff1e1e);
              mat.emissiveIntensity = this.headlightsOn ? 1.2 : 0.35;
              this.lights.tailLightMats.push(mat);
            } else if (mat.name === 'Material.003') {
              // Matte black rubber / window seals / underbody trim
              mat.color.setHex(0x14181e);
              mat.metalness = 0.04;
              mat.roughness = 0.88;
              mat.envMapIntensity = 0.18;
            } else if (mat.name === 'Material.004') {
              // Exhaust tip & brushed metal accents
              mat.metalness = 0.78;
              mat.roughness = 0.28;
              mat.envMapIntensity = 0.8;
            } else if (mat.name === 'Material.010' || mat.name === 'Material.012') {
              // Alloy wheels & tires
              mat.roughness = Math.max(mat.roughness, 0.42);
              mat.metalness = Math.min(mat.metalness, 0.55);
              mat.envMapIntensity = 0.5;
            } else if (mat.metalness > 0.85 && mat.roughness > 0.45) {
              mat.metalness = 0.25;
              mat.envMapIntensity = 0.35;
            }
          }
        });

        // Rig body & wheels in a clean identity-space temporary root so async loading
        // is completely immune to this.root's world position/heading or suspension bounce.
        const tempRoot = new THREE.Group();
        tempRoot.add(scene);
        tempRoot.updateMatrixWorld(true);

        const rearLeftHub = new THREE.Group();
        const rearRightHub = new THREE.Group();
        this.rigWheel(tempRoot, scene, 'wheel-fl-lr', 'caliper-fl-lr', this.frontLeftPivot);
        this.rigWheel(tempRoot, scene, 'wheel-fr-lr', 'caliper-fr-lr', this.frontRightPivot);
        this.rigWheel(tempRoot, scene, 'wheel-rl-lr', 'caliper-rl-lr', rearLeftHub);
        this.rigWheel(tempRoot, scene, 'wheel-rr-lr', 'caliper-rr-lr', rearRightHub);

        // Move rigged body into bodyGroup (gets suspension roll/pitch/bounce)
        // and wheel hubs into root (stay grounded on the road)
        this.bodyGroup.add(scene);
        this.root.add(this.frontLeftPivot, this.frontRightPivot, rearLeftHub, rearRightHub);

        // Reflection fitting is cosmetic. Mount the complete car and its wheels first,
        // so an unavailable/malformed pane can never prevent the vehicle from appearing.
        this.fitDoorMirrors();
      },
      undefined,
      (err) => {
        console.error('Failed to load Nissan Skyline R34 model:', err);
      }
    );
  }

  private fitDoorMirrors(): void {
    this.bodyGroup.updateWorldMatrix(true, true);
    const worldToBody = this.bodyGroup.matrixWorld.clone().invert();
    const sourceToBody = new THREE.Matrix4();
    for (const mesh of this.cabinGlassMeshes) {
      sourceToBody.multiplyMatrices(worldToBody, mesh.matrixWorld);
      for (const side of [-1, 1] as const) {
        let geometry: THREE.BufferGeometry | null = null;
        try {
          geometry = extractSkylineDoorMirrorGeometry(mesh.geometry, sourceToBody, side);
          if (geometry) this.interior.setDoorMirrorGeometry(side, geometry);
        } catch (error) {
          // Keep the interior's fallback pane and release a rejected optional copy.
          geometry?.dispose();
          console.warn('Failed to fit Nissan Skyline door mirror:', error);
        }
      }
    }
  }

  private rigWheel(
    tempRoot: THREE.Group,
    gltfRoot: THREE.Object3D,
    wheelName: string,
    caliperName: string,
    hubGroup: THREE.Group
  ): void {
    const wheelNode = gltfRoot.getObjectByName(wheelName);
    if (!wheelNode) return;

    tempRoot.updateMatrixWorld(true);

    // Compute exact wheel hub center & radius in identity car space
    const wheelBox = new THREE.Box3().setFromObject(wheelNode);
    const localCenter = wheelBox.getCenter(new THREE.Vector3());

    const size = wheelBox.getSize(new THREE.Vector3());
    if (size.y > 0.2) {
      this.wheelRadius = size.y * 0.5;
    }

    hubGroup.position.copy(localCenter);
    tempRoot.add(hubGroup);
    tempRoot.updateMatrixWorld(true);

    // Detach brake caliper first so it steers with the hub without spinning with the tire
    const caliperNode = wheelNode.getObjectByName(caliperName);
    if (caliperNode) {
      hubGroup.attach(caliperNode);
    }

    // Create spin group at hub origin and attach the wheel (plus brake disc) to it
    const spinGroup = new THREE.Group();
    hubGroup.add(spinGroup);
    tempRoot.updateMatrixWorld(true);
    spinGroup.attach(wheelNode);

    this.wheels.push(spinGroup);
  }

  public setHeadlights(on: boolean): void {
    this.headlightsOn = on;
    const intensity = on ? 68 : 0;
    this.lights.headlightLeft.intensity = intensity;
    this.lights.headlightRight.intensity = intensity;
    for (const m of this.lights.headlightMats) {
      m.emissiveIntensity = on ? (m.name === 'glass-0' ? 1.4 : 2.6) : 0.12;
    }
  }

  public areHeadlightsOn(): boolean {
    return this.headlightsOn;
  }

  public setRadioStatus(status: RadioStatus): void {
    this.interior.setRadioStatus(status);
  }

  public setInteriorView(active: boolean): void {
    if (this.interiorViewActive === active) return;
    this.interiorViewActive = active;
    this.interior.group.visible = active;
    for (const m of this.cabinGlassMeshes) {
      m.visible = !active;
    }
  }

  /** Updates the cockpit's working mirrors; call once per frame after the main render. */
  public renderMirrors(renderer: THREE.WebGLRenderer, scene: THREE.Scene, fineVegetation?: THREE.Object3D): void {
    this.interior.renderMirrors(renderer, scene, fineVegetation);
  }

  public getInteriorCameraPose(outPos: THREE.Vector3, outLook: THREE.Vector3): void {
    this.root.updateMatrixWorld(true);
    outPos.copy(this.interiorEyeLocal);
    outPos.x += this.getInteriorHeadLean();
    outPos.applyMatrix4(this.bodyGroup.matrixWorld);
    outLook.copy(this.interiorLookLocal);
    outLook.x += this.getInteriorHeadLook();
    outLook.applyMatrix4(this.bodyGroup.matrixWorld);
  }

  /** Lateral look-target shift (m at the 24 m look distance): ~7° of head yaw at full lock. */
  public getInteriorHeadLook(): number {
    return this.headTurn * 3.0;
  }

  /** Lateral eye shift (m): the head leans a few centimetres into the corner. */
  public getInteriorHeadLean(): number {
    return this.headTurn * 0.035;
  }

  public updateVisuals(
    dt: number,
    speed: number,
    steerAngle: number,
    braking: boolean,
    reversing: boolean,
    lateralG: number,
    accelG: number,
    burnout = 0,
    rpm = 950
  ): void {
    // Steer front wheels & interior cockpit wheel/hands
    this.frontLeftPivot.rotation.y = steerAngle;
    this.frontRightPivot.rotation.y = steerAngle;
    this.interior.updateSteering(steerAngle, dt);
    // Head follows the steering with a slight delay (positive steerAngle turns the wheels left)
    const headTarget = THREE.MathUtils.clamp(-steerAngle / 0.46, -1, 1);
    this.headTurn += (headTarget - this.headTurn) * (1 - Math.exp(-dt * 3.5));
    this.interior.updateGauges(speed, dt, rpm);

    // Spin all wheels based on forward speed
    const spinDelta = -(speed * dt) / this.wheelRadius;
    // In a burnout the rears (rigged third and fourth) spin as if the car were doing ~110 km/h
    const burnSpin = -(30 * burnout * dt) / this.wheelRadius;
    this.wheels.forEach((w, i) => {
      w.rotation.x += spinDelta + (i >= 2 ? burnSpin : 0);
    });

    // Sporty suspension roll & pitch (slightly stiffer than a hatchback)
    const targetRoll = THREE.MathUtils.clamp(-lateralG * 0.026, -0.075, 0.075);
    const targetPitch = THREE.MathUtils.clamp(accelG * 0.013, -0.045, 0.045);
    this.bodyGroup.rotation.z = THREE.MathUtils.lerp(
      this.bodyGroup.rotation.z,
      targetRoll,
      Math.min(1, dt * 9)
    );
    this.bodyGroup.rotation.x = THREE.MathUtils.lerp(
      this.bodyGroup.rotation.x,
      targetPitch,
      Math.min(1, dt * 9)
    );

    // Iconic quad round tail & brake lights
    const tailIntensity = braking ? 3.2 : this.headlightsOn ? 1.25 : 0.3;
    for (const m of this.lights.tailLightMats) {
      m.emissiveIntensity = tailIntensity;
    }
    for (const m of this.lights.reverseLightMats) {
      m.emissiveIntensity = reversing ? 2.2 : 0.0;
    }
  }
}
