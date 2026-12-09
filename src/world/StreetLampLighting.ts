import * as THREE from 'three';

/** Existing pole position and the perpendicular pointing out from its road. */
export interface RoadsideLamp {
  x: number;
  z: number;
  nx: number;
  nz: number;
  roadWidth: number;
  baseY: number;
}

/** Null excludes water/grass; cross is the signed distance from this lamp's road centre. */
export type LampSurfaceHeight = (x: number, z: number, cross: number, lamp: RoadsideLamp) => number | null;
export const STREET_LAMP_LIGHT_BUDGET = 4;

/** Static ground pools in one draw, plus a small reused light budget for nearby actors. */
export class StreetLampLighting {
  public readonly pools: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  public readonly actorLights: THREE.PointLight[] = [];
  private readonly nearest = new Int32Array(STREET_LAMP_LIGHT_BUDGET);
  private readonly nearestDistanceSq = new Float64Array(STREET_LAMP_LIGHT_BUDGET);

  constructor(private readonly lamps: readonly RoadsideLamp[], surfaceHeight: LampSurfaceHeight) {
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const acrossRadius = 4.2, alongRadius = 6.5;
    const acrossSteps = 14, alongSteps = 20;
    for (const lamp of lamps) {
      // A gently roadward beam: centred just inside the near lane, under the lamp arm.
      const cx = lamp.x - lamp.nx * 1.6, cz = lamp.z - lamp.nz * 1.6;
      const valid: boolean[] = [];
      const start = positions.length / 3;
      for (let iz = 0; iz <= alongSteps; iz++) {
        const v = (iz / alongSteps) * 2 - 1;
        for (let ix = 0; ix <= acrossSteps; ix++) {
          const u = (ix / acrossSteps) * 2 - 1;
          const cross = lamp.roadWidth / 2 - 0.4 + u * acrossRadius;
          const x = cx + lamp.nx * u * acrossRadius - lamp.nz * v * alongRadius;
          const z = cz + lamp.nz * u * acrossRadius + lamp.nx * v * alongRadius;
          const height = surfaceHeight(x, z, cross, lamp);
          valid.push(height !== null);
          positions.push(x, (height ?? lamp.baseY) + 0.012, z);
          uvs.push(u, v);
        }
      }
      const row = acrossSteps + 1;
      for (let iz = 0; iz < alongSteps; iz++) {
        for (let ix = 0; ix < acrossSteps; ix++) {
          const a = iz * row + ix, b = a + 1, c = a + row, d = c + 1;
          // Exclude whole edge triangles rather than spill light onto unrelated ground.
          if (valid[a] && valid[b] && valid[c]) indices.push(start + a, start + c, start + b);
          if (valid[b] && valid[d] && valid[c]) indices.push(start + b, start + c, start + d);
        }
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeBoundingSphere();
    const material = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        { uNight: { value: 0 }, uWarm: { value: new THREE.Color(0xffce8a) } },
      ]),
      vertexShader: /* glsl */ `
        varying vec2 vPool;
        #include <fog_pars_vertex>
        void main() {
          vPool = uv;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uNight;
        uniform vec3 uWarm;
        varying vec2 vPool;
        #include <fog_pars_fragment>
        void main() {
          float radius = length(vPool);
          float softPool = 1.0 - smoothstep(0.08, 1.0, radius);
          float alpha = uNight * softPool * softPool * 0.14;
          // Additive light must fade into fog, rather than adding the fog colour.
          #ifdef USE_FOG
            #ifdef FOG_EXP2
              float veil = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
            #else
              float veil = smoothstep(fogNear, fogFar, vFogDepth);
            #endif
            alpha *= 1.0 - veil;
          #endif
          gl_FragColor = vec4(uWarm, alpha);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      fog: true,
      toneMapped: false,
    });
    this.pools = new THREE.Mesh(geometry, material);
    this.pools.name = 'StreetLampGroundPools';
    this.pools.visible = false;
    // These lights move between existing poles. Add them to a dynamic parent, never
    // to StaticSceneryGroup; their count is constant to avoid shader recompilation.
    for (let i = 0; i < STREET_LAMP_LIGHT_BUDGET; i++) {
      const light = new THREE.PointLight(0xffce8a, 0, 17, 2);
      light.castShadow = false;
      this.actorLights.push(light);
    }
  }

  public update(dayFactor: number, playerX: number, playerZ: number): void {
    const night = 1 - THREE.MathUtils.smoothstep(dayFactor, 0.03, 0.4);
    this.pools.material.uniforms.uNight.value = night;
    this.pools.visible = night > 0;
    this.nearest.fill(-1);
    this.nearestDistanceSq.fill(70 * 70);
    if (night > 0) {
      for (let i = 0; i < this.lamps.length; i++) {
        const lamp = this.lamps[i];
        const dx = lamp.x - playerX, dz = lamp.z - playerZ;
        const distanceSq = dx * dx + dz * dz;
        for (let slot = 0; slot < STREET_LAMP_LIGHT_BUDGET; slot++) {
          if (distanceSq >= this.nearestDistanceSq[slot]) continue;
          for (let next = STREET_LAMP_LIGHT_BUDGET - 1; next > slot; next--) {
            this.nearestDistanceSq[next] = this.nearestDistanceSq[next - 1];
            this.nearest[next] = this.nearest[next - 1];
          }
          this.nearestDistanceSq[slot] = distanceSq;
          this.nearest[slot] = i;
          break;
        }
      }
    }
    for (let slot = 0; slot < STREET_LAMP_LIGHT_BUDGET; slot++) {
      const light = this.actorLights[slot];
      const lamp = this.lamps[this.nearest[slot]];
      if (!lamp) { light.intensity = 0; continue; }
      light.position.set(lamp.x - lamp.nx * 0.45, lamp.baseY + 6.2, lamp.z - lamp.nz * 0.45);
      const distance = Math.sqrt(this.nearestDistanceSq[slot]);
      light.intensity = night * 22 * (1 - THREE.MathUtils.smoothstep(distance, 30, 70));
    }
  }
}
