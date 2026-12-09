import { circleBoxContact } from './CollisionGeometry';
import * as THREE from 'three';
import {
  BASIN_RIVERS,
  ColliderBox,
  HALNY_PIER,
  LANDMARKS,
  OSM_BUILDINGS,
  OSM_POLYLINES,
  OSM_RAILWAYS,
  PIER_DECK_Y,
  ROADS,
  WORLD_BOUNDS,
  damLineZ,
  getPierDeckHeight,
  getBridgeDeckHeight,
  getRaisedSurfaceLift,
  getRoadSurfaceHeight,
  isPointInLake,
  getShoreXAtZ,
  getTerrainHeight,
  isPointInFootballPitch,
  pointToSegmentDistance,
  signedLakeDistance,
} from './mapData';
import { SpeedBump, buildRoadNetwork, findBeskidzkaThroughCentre } from './RoadBuilder';
import { buildRailroadNetwork } from './RailroadBuilder';
import { buildPrzegibekScenery } from './PrzegibekScenery';
import { buildZarzeczeEmbankment } from './EmbankmentBuilder';
import { isNearEmbankment } from './zarzeczeEmbankment';
import { RiverBridgeResult, buildRiversAndCoreBridges } from './RiverAndBridgeBuilder';
import { WorldStreamer } from './WorldStreamer';
import { StaticSceneryGroup } from './StaticSceneryGroup';
import { RoadsideLamp, StreetLampLighting } from './StreetLampLighting';
import { createTerrainMaterial } from './TerrainMaterial';
import { TreeInstance, buildTreeMeshes, pickTreeSpecies } from './TreeBuilder';
import { createWaterMaterial } from './ProceduralSurfaces';
import { lakeWaveAt, registerLakeWaterPlane } from './lakeWater';
import realTrees from './zarzeczeTrees.json';

/** [x, z, conifer (1) or deciduous (0)] */
const REAL_TREES = realTrees as Array<[number, number, number]>;
import { buildZarzeczeBuildings } from './BuildingBuilder';
import { buildFootballPitch } from './FootballPitchBuilder';
import { BeskidySkylineResult, buildBeskidySkyline } from './BeskidySkyline';

interface Sailboat {
  group: THREE.Group;
  baseY: number;
  phase: number;
}

export class ZarzeczeWorld {
  public readonly group = new THREE.Group();
  private readonly staticScenery = new StaticSceneryGroup();
  public readonly colliders: ColliderBox[] = [];
  public readonly speedBumps: SpeedBump[] = [];

  private waterMesh!: THREE.Mesh;
  private waterBasePositions!: Float32Array;
  private sailboats: Sailboat[] = [];
  private windowMaterials: THREE.MeshStandardMaterial[] = [];
  private streetLampBulbMats: THREE.MeshStandardMaterial[] = [];
  private streetLighting!: StreetLampLighting;

  // Lighting & Sky (dual-cascade texel-snapped sun shadows: near crisp + far basin)
  private sunLight!: THREE.DirectionalLight;
  private farShadowLight!: THREE.DirectionalLight;
  private hemiLight!: THREE.HemisphereLight;
  private ambientLight!: THREE.AmbientLight;
  private sunDisc!: THREE.Mesh;
  private readonly shadowDir = new THREE.Vector3();
  private readonly shadowRight = new THREE.Vector3();
  private readonly shadowUp = new THREE.Vector3();
  private readonly shadowTarget = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private skyline!: BeskidySkylineResult;
  private streamer!: WorldStreamer;
  private riversAndBridges!: RiverBridgeResult;
  private scene: THREE.Scene;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.group.add(this.staticScenery);
    this.setupLights();
    this.buildTerrain();
    this.skyline = buildBeskidySkyline();
    this.group.add(this.skyline.group);
    this.buildLakeAndMarina();
    this.riversAndBridges = buildRiversAndCoreBridges();
    this.staticScenery.add(this.riversAndBridges.group);
    // Jezioro Międzybrodzkie and the turnaround at Przełęcz Przegibek
    const przegibek = buildPrzegibekScenery();
    this.staticScenery.add(przegibek.group);
    this.colliders.push(...przegibek.colliders);
    // The wał between Zarzecze and the lake
    this.staticScenery.add(buildZarzeczeEmbankment());
    this.buildRoads();
    this.buildRailroad();
    this.buildBuildings();
    // Boisko przy ul. Sportowej — turf, goals, fences, dugouts, bleachers, floodlights
    const pitch = buildFootballPitch();
    this.group.add(pitch.group);
    this.colliders.push(...pitch.colliders);
    this.windowMaterials.push(...pitch.lightMaterials);
    this.buildStreetLamps();
    this.buildTrees();
    this.buildTownSigns();
  }

  /**
   * Returns only colliders near (x, z) from Zarzecze core + currently loaded streamed chunks,
   * keeping per-frame collision checks lightweight across the entire lake basin.
   */
  public getActiveColliders(x: number, z: number): ColliderBox[] {
    const pad = 160;
    const out: ColliderBox[] = [];
    for (const c of this.colliders) {
      if (c.maxX >= x - pad && c.minX <= x + pad && c.maxZ >= z - pad && c.minZ <= z + pad) {
        out.push(c);
      }
    }
    const streamed = this.streamer.getStreamedColliders(x, z);
    for (const c of streamed) {
      if (c.maxX >= x - pad && c.minX <= x + pad && c.maxZ >= z - pad && c.minZ <= z + pad) {
        out.push(c);
      }
    }
    return out;
  }

  /** Moored sailboats near Przystań „Halny”, as hull circles the drivable boat can bump into. */
  public getMooredBoatCircles(): Array<{ x: number; z: number; r: number }> {
    const out: Array<{ x: number; z: number; r: number }> = [];
    for (const b of this.sailboats) {
      // 5.2 m hull along local Z: two circles fore and aft
      const fx = Math.sin(b.group.rotation.y);
      const fz = Math.cos(b.group.rotation.y);
      for (const off of [-1.5, 1.5]) {
        out.push({ x: b.group.position.x + fx * off, z: b.group.position.z + fz * off, r: 1.1 });
      }
    }
    return out;
  }

  private setupLights(): void {
    this.hemiLight = new THREE.HemisphereLight(0x9bd7ff, 0x3b5e38, 0.85);
    this.scene.add(this.hemiLight);

    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.28);
    this.scene.add(this.ambientLight);

    // Near/hero shadow cascade: 92 m x 92 m @ 2048px (~4.5 cm/texel) for razor-sharp shadows
    // around the car, bikes, cyclist, curbs, trees & nearby buildings
    this.sunLight = new THREE.DirectionalLight(0xfff6e0, 1.25);
    this.sunLight.position.set(120, 160, 80);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.width = 2048;
    this.sunLight.shadow.mapSize.height = 2048;
    this.sunLight.shadow.camera.near = 40;
    this.sunLight.shadow.camera.far = 420;
    const nearD = 46;
    this.sunLight.shadow.camera.left = -nearD;
    this.sunLight.shadow.camera.right = nearD;
    this.sunLight.shadow.camera.top = nearD;
    this.sunLight.shadow.camera.bottom = -nearD;
    this.sunLight.shadow.bias = -0.0001;
    this.sunLight.shadow.normalBias = 0.035;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Far shadow cascade: 370 m x 370 m @ 2048px for grounded distant buildings, bridges & hills
    this.farShadowLight = new THREE.DirectionalLight(0xfff6e0, 0.45);
    this.farShadowLight.position.set(120, 160, 80);
    this.farShadowLight.castShadow = true;
    this.farShadowLight.shadow.mapSize.width = 2048;
    this.farShadowLight.shadow.mapSize.height = 2048;
    this.farShadowLight.shadow.camera.near = 20;
    this.farShadowLight.shadow.camera.far = 520;
    const farD = 185;
    this.farShadowLight.shadow.camera.left = -farD;
    this.farShadowLight.shadow.camera.right = farD;
    this.farShadowLight.shadow.camera.top = farD;
    this.farShadowLight.shadow.camera.bottom = -farD;
    this.farShadowLight.shadow.bias = -0.00025;
    this.farShadowLight.shadow.normalBias = 0.09;
    this.scene.add(this.farShadowLight);
    this.scene.add(this.farShadowLight.target);

    this.sunDisc = new THREE.Mesh(
      new THREE.SphereGeometry(18, 16, 16),
      new THREE.MeshBasicMaterial({ color: 0xfff3b0, depthWrite: false, fog: false })
    );
    this.sunDisc.renderOrder = -15;
    this.scene.add(this.sunDisc);
  }

  private buildTerrain(): void {
    // Chunked LOD terrain & on-demand outer lake-basin streaming (800 m tiles)
    this.streamer = new WorldStreamer(createTerrainMaterial());
    this.group.add(this.streamer.group);
  }

  private buildLakeAndMarina(): void {
    // Full Jezioro Żywieckie water plane covering X: [-400, 4400], Z: [-3300, 2800] at y = -0.35
    // Naturally clips against the closed shoreline terrain all around Zarzecze, Tresna, Oczków & Żywiec!
    const waterW = 4800;
    const waterD = 6100;
    const waterGeo = new THREE.PlaneGeometry(waterW, waterD, 48, 64);
    waterGeo.rotateX(-Math.PI / 2);
    // Stop the plane at the downstream face of Zapora w Tresnej: the Soła valley below the dam
    // lies lower than this lake and must not show its water
    const wp = waterGeo.attributes.position;
    for (let i = 0; i < wp.count; i++) {
      const wx = wp.getX(i) + 2000;
      const northEdge = damLineZ(wx) + 250; // local z of the dam line (plane centred at z = -250)
      if (wp.getZ(i) < northEdge) wp.setZ(i, northEdge);
    }
    this.waterBasePositions = new Float32Array(waterGeo.attributes.position.array);

    // Ripples and sky reflection are generated in the shader (ProceduralSurfaces.ts)
    const waterMat = createWaterMaterial({
      color: 0x1b7fa3,
      roughness: 0.18,
      metalness: 0.42,
      transparent: true,
      opacity: 0.88,
    });

    this.waterMesh = new THREE.Mesh(waterGeo, waterMat);
    this.waterMesh.position.set(2000, -0.35, -250);
    // Boats, swimmers and splashes read the surface height from the same plane (lakeWater.ts)
    registerLakeWaterPlane({
      centerX: this.waterMesh.position.x,
      centerZ: this.waterMesh.position.z,
      baseY: this.waterMesh.position.y,
      width: waterGeo.parameters.width,
      depth: waterGeo.parameters.height,
      segX: waterGeo.parameters.widthSegments,
      segZ: waterGeo.parameters.heightSegments,
    });
    this.waterMesh.receiveShadow = true;
    // Wave heights animate vertices, not this mesh's transform.
    this.staticScenery.add(this.waterMesh);

    // Przystań KŻ "Halny" at real OSM coordinates HALNY_PIER (x = 426..516, z = -124)
    const pierZ = HALNY_PIER.z;
    const hw = HALNY_PIER.halfWidth;

    const woodMat = new THREE.MeshStandardMaterial({ color: 0x9a6b3e, roughness: 0.85 });
    const postMat = new THREE.MeshStandardMaterial({ color: 0x5c3d22, roughness: 0.9 });

    // Deck draped along getPierDeckHeight(x): boardwalk on the bank, level over the water
    const deckSamples: Array<[number, number]> = [];
    for (let x = HALNY_PIER.xStart; x < HALNY_PIER.xEnd; x += 2) {
      deckSamples.push([x, getPierDeckHeight(x)]);
    }
    deckSamples.push([HALNY_PIER.xEnd, getPierDeckHeight(HALNY_PIER.xEnd)]);

    const pierDeck = new THREE.Mesh(this.createDrapedSlab(deckSamples, pierZ, hw, 0.25), woodMat);
    pierDeck.castShadow = true;
    pierDeck.receiveShadow = true;
    this.staticScenery.add(pierDeck);

    // Short ramp from the ground (3 m inland) up to the deck's landward end
    const rampX0 = HALNY_PIER.xStart - 3;
    const rampGround = Math.max(
      getTerrainHeight(rampX0, pierZ - hw),
      getTerrainHeight(rampX0, pierZ),
      getTerrainHeight(rampX0, pierZ + hw)
    );
    const ramp = new THREE.Mesh(
      this.createDrapedSlab(
        [
          [rampX0, rampGround + 0.02],
          [HALNY_PIER.xStart, deckSamples[0][1]],
        ],
        pierZ,
        hw,
        0.25
      ),
      woodMat
    );
    ramp.receiveShadow = true;
    this.staticScenery.add(ramp);

    // Pier posts & mooring bollards, only where the deck is level over the water
    for (let x = HALNY_PIER.xStart + 4; x <= HALNY_PIER.xEnd - 2; x += 10) {
      if (getPierDeckHeight(x) > PIER_DECK_Y + 0.01) continue;
      for (const zOff of [-hw + 0.35, hw - 0.35]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 1.8, 7), postMat);
        post.position.set(x, -0.1, pierZ + zOff);
        this.staticScenery.add(post);
      }
    }

    // Sailboats moored near Halny pier and out on Jezioro Żywieckie (always verified over water)
    const boatSpecs = [
      { x: 505, z: pierZ + 14, rot: 0.4, sail: 0xffffff },
      { x: 526, z: pierZ - 14, rot: -0.6, sail: 0x38bdf8 },
      { x: 545, z: pierZ + 18, rot: 0.2, sail: 0xfacc15 },
      { x: 560, z: pierZ - 24, rot: 1.1, sail: 0xffffff },
      { x: 615, z: -210, rot: 0.8, sail: 0xf97316 },
      { x: 640, z: -20, rot: -0.5, sail: 0xffffff },
      { x: 675, z: 95, rot: 0.3, sail: 0x22d3ee },
      { x: 630, z: 215, rot: -1.2, sail: 0xfef08a },
    ];

    for (const b of boatSpecs) {
      let safeX = Math.max(b.x, getShoreXAtZ(b.z) + 18);
      while (signedLakeDistance(safeX, b.z) < 18 && safeX < 1000) {
        safeX += 12;
      }
      const boat = this.createSailboat(b.sail);
      boat.position.set(safeX, -0.25, b.z);
      boat.rotation.y = b.rot;
      this.group.add(boat);
      this.sailboats.push({
        group: boat,
        baseY: -0.25,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  /**
   * Slab running along +X whose top follows samples [x, topY], spanning z = zc ± halfW,
   * `thickness` deep, with top, bottom, side and end faces (flat-shaded).
   */
  private createDrapedSlab(
    samples: Array<[number, number]>,
    zc: number,
    halfW: number,
    thickness: number
  ): THREE.BufferGeometry {
    const verts: number[] = [];
    const quad = (a: number[], b: number[], c: number[], d: number[]) => {
      // a-b-c-d counter-clockwise seen from outside
      verts.push(...a, ...b, ...c, ...a, ...c, ...d);
    };
    const z0 = zc - halfW;
    const z1 = zc + halfW;

    for (let i = 0; i < samples.length - 1; i++) {
      const [xa, ta] = samples[i];
      const [xb, tb] = samples[i + 1];
      const ba = ta - thickness;
      const bb = tb - thickness;
      quad([xa, ta, z1], [xb, tb, z1], [xb, tb, z0], [xa, ta, z0]); // top
      quad([xa, ba, z0], [xb, bb, z0], [xb, bb, z1], [xa, ba, z1]); // bottom
      quad([xa, ba, z1], [xb, bb, z1], [xb, tb, z1], [xa, ta, z1]); // south side
      quad([xb, bb, z0], [xa, ba, z0], [xa, ta, z0], [xb, tb, z0]); // north side
    }

    const [xs, ts] = samples[0];
    const [xe, te] = samples[samples.length - 1];
    quad([xs, ts - thickness, z0], [xs, ts - thickness, z1], [xs, ts, z1], [xs, ts, z0]); // west end
    quad([xe, te - thickness, z1], [xe, te - thickness, z0], [xe, te, z0], [xe, te, z1]); // east end

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.computeVertexNormals();
    return geo;
  }

  private createSailboat(sailColor: number): THREE.Group {
    const g = new THREE.Group();
    const hull = new THREE.Mesh(
      new THREE.BoxGeometry(1.7, 0.65, 5.2),
      new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 })
    );
    hull.position.y = 0.2;
    g.add(hull);

    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(1.74, 0.16, 5.22),
      new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.4 })
    );
    stripe.position.y = 0.32;
    g.add(stripe);

    const mast = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.06, 6.2, 6),
      new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.6 })
    );
    mast.position.set(0, 3.3, -0.3);
    g.add(mast);

    const sailGeo = new THREE.BufferGeometry();
    const verts = new Float32Array([0, 1.1, -0.2, 0, 6.2, -0.2, 0, 1.2, 2.2]);
    sailGeo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    sailGeo.computeVertexNormals();
    const sail = new THREE.Mesh(
      sailGeo,
      new THREE.MeshStandardMaterial({
        color: sailColor,
        side: THREE.DoubleSide,
        roughness: 0.6,
      })
    );
    g.add(sail);

    return g;
  }

  private buildRoads(): void {
    const { group, colliders, speedBumps } = buildRoadNetwork();
    this.staticScenery.add(group);
    this.colliders.push(...colliders);
    this.speedBumps.push(...speedBumps);
  }

  private buildRailroad(): void {
    const { group, colliders } = buildRailroadNetwork();
    this.staticScenery.add(group);
    this.colliders.push(...colliders);
  }

  private buildBuildings(): void {
    const buildingsResult = buildZarzeczeBuildings(OSM_BUILDINGS, ROADS, LANDMARKS);
    this.staticScenery.add(buildingsResult.group);
    this.colliders.push(...buildingsResult.colliders);
    this.windowMaterials.push(...buildingsResult.windowMaterials);
  }

  /**
   * Street lamps positioned dynamically on the roadside shoulder (width/2 + 1.2m)
   * along real ul. Beskidzka & ul. Wyszyńskiego, skipping any spot near another road.
   */
  private buildStreetLamps(): void {
    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      metalness: 0.6,
      roughness: 0.4,
    });

    const lampCoords: RoadsideLamp[] = [];
    const targetPolys = OSM_POLYLINES.filter(
      (p) => p.name.includes('Beskidzka') || p.name.includes('Wyszyńskiego')
    );

    for (const poly of targetPolys) {
      const off = poly.width / 2 + 1.2;
      for (let i = 0; i < poly.points.length - 1; i++) {
        const [x1, z1] = poly.points[i];
        const [x2, z2] = poly.points[i + 1];
        const dx = x2 - x1;
        const dz = z2 - z1;
        const len = Math.hypot(dx, dz);
        if (len < 24) continue;

        const ux = dx / len;
        const uz = dz / len;
        const nx = uz;
        const nz = -ux;

        for (let d = 18; d <= len - 18; d += 52) {
          const px = x1 + ux * d + nx * off;
          const pz = z1 + uz * d + nz * off;

          // Never place inside another road segment
          if (this.isNearOtherRoad(px, pz, poly.id, 1.2)) continue;

          if (isPointInLake(px, pz)) continue;
          lampCoords.push({
            x: px,
            z: pz,
            nx,
            nz,
            roadWidth: poly.width,
            baseY: getBridgeDeckHeight(px, pz) ?? (getTerrainHeight(px, pz) + getRaisedSurfaceLift(px, pz)),
          });
        }
      }
    }

    const poleGeo = new THREE.CylinderGeometry(0.1, 0.14, 6.8, 6);
    const bulbGeo = new THREE.BoxGeometry(0.65, 0.22, 0.35);

    const bulbMat = new THREE.MeshStandardMaterial({
      color: 0xfff7d6,
      emissive: 0xffd27d,
      emissiveIntensity: 0.1,
    });
    this.streetLampBulbMats.push(bulbMat);

    for (const lc of lampCoords) {
      const baseY = lc.baseY;
      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.set(lc.x, baseY + 3.4 - 0.15, lc.z); // sunk so the base never floats on a slope
      pole.castShadow = true;
      this.staticScenery.add(pole);

      const bulb = new THREE.Mesh(bulbGeo, bulbMat);
      bulb.position.set(lc.x - lc.nx * 0.45, baseY + 6.75, lc.z - lc.nz * 0.45);
      this.staticScenery.add(bulb);
    }
    this.streetLighting = new StreetLampLighting(lampCoords, (x, z, cross, lamp) => {
      if (isPointInLake(x, z)) return null;
      const raised = getRaisedSurfaceLift(x, z);
      if (Math.abs(cross) > lamp.roadWidth / 2 && raised <= 0) return null;
      return raised > 0
        ? Math.max(getRoadSurfaceHeight(x, z), getTerrainHeight(x, z) + raised)
        : getRoadSurfaceHeight(x, z);
    });
    this.staticScenery.add(this.streetLighting.pools);
    // Reassigned lights must remain outside the frozen static transform subtree.
    this.group.add(...this.streetLighting.actorLights);
  }

  /**
   * ~220 instanced Beskid spruces & deciduous trees across [-520, 420],
   * avoiding roads, lake (x > getShoreXAtZ(z) - 8), and building colliders.
   */
  private buildTrees(): void {
    let seed = 4242;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    const trees: TreeInstance[] = [];

    // Coarse lookup of where houses stand, so garden trees differ from field and forest trees
    const GARDEN_CELL = 24;
    const gardenCells = new Set<string>();
    for (const b of OSM_BUILDINGS) {
      const cx = Math.floor(b.x / GARDEN_CELL);
      const cz = Math.floor(b.z / GARDEN_CELL);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) gardenCells.add(`${cx + dx},${cz + dz}`);
      }
    }

    // Real tree positions: canopy detected in the GUGiK orthophoto (see zarzeczeTrees.json),
    // so woods, stream gullies and garden trees stand where they do in Zarzecze.
    for (const [x, z, conifer] of REAL_TREES) {
      const lakeDist = signedLakeDistance(x, z);
      if (lakeDist > -8) continue;
      if (isNearEmbankment(x, z, 2.5)) continue;
      if (isPointInFootballPitch(x, z, 6)) continue;
      if (this.isTooCloseToRoad(x, z, 7.5)) continue;
      if (this.isTooCloseToRail(x, z, 6.5)) continue;
      if (this.isTooCloseToRiver(x, z, 3.0)) continue;
      if (this.isInsideCollider(x, z, 3.0)) continue;

      const species = pickTreeSpecies(x, z, {
        conifer: conifer === 1 || rand() > 0.9,
        nearWater: lakeDist > -45 || this.isTooCloseToRiver(x, z, 20),
        nearBuilding: gardenCells.has(`${Math.floor(x / GARDEN_CELL)},${Math.floor(z / GARDEN_CELL)}`),
      });
      trees.push({ x, y: getTerrainHeight(x, z), z, species });

      // Only trees the car can reach need a collider
      if (
        x >= WORLD_BOUNDS.minX - 20 &&
        x <= WORLD_BOUNDS.maxX + 20 &&
        z >= WORLD_BOUNDS.minZ - 20 &&
        z <= WORLD_BOUNDS.maxZ + 20
      ) {
        const half = species === 'oak' || species === 'willow' ? 0.7 : species === 'birch' || species === 'apple' ? 0.35 : 0.5;
        this.colliders.push({
          minX: x - half,
          maxX: x + half,
          minZ: z - half,
          maxZ: z + half,
          label: 'Drzewo',
        });
      }
    }

    // One instanced mesh per species variant (spruce, pine, birch, oak, lime, poplar, willow, apple)
    for (const mesh of buildTreeMeshes(trees)) {
      this.staticScenery.add(mesh);
    }
  }

  /**
   * Classic Polish "ZARZECZE" entry (E-17a) and crossed-out exit (E-18a) signs positioned
   * dynamically on the north-east and south-west boundaries of real ul. Beskidzka.
   */
  private buildTownSigns(): void {
    // ul. Beskidzka is several OSM ways: the north-east boundary is the start of the way through
    // the centre, the south-west boundary is the end of whichever way reaches furthest out.
    const beskidzka = findBeskidzkaThroughCentre(OSM_POLYLINES)?.poly;
    if (!beskidzka || beskidzka.points.length < 2) return;
    const farEnd = (p: { points: Array<[number, number]> }) =>
      Math.hypot(...p.points[p.points.length - 1]);
    const southWay = OSM_POLYLINES.filter(
      (p) => p.name.includes('Beskidzka') && p.points.length >= 2
    ).reduce((a, b) => (farEnd(b) > farEnd(a) ? b : a), beskidzka);

    const entryTex = this.createSignTexture('ZARZECZE', '#f8fafc', '#0f172a', false);
    const exitTex = this.createSignTexture('ZARZECZE', '#f8fafc', '#0f172a', true);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.5, roughness: 0.45 });
    const backMat = new THREE.MeshStandardMaterial({ color: 0xb4bec8, metalness: 0.35, roughness: 0.55 });
    const entryFrontMat = new THREE.MeshStandardMaterial({ map: entryTex, roughness: 0.4 });
    const exitFrontMat = new THREE.MeshStandardMaterial({ map: exitTex, roughness: 0.4 });

    // BoxGeometry material order: [+X, -X, +Y, -Y, +Z (front), -Z (back)]
    const entryBoardMats = [backMat, backMat, backMat, backMat, entryFrontMat, backMat];
    const exitBoardMats = [backMat, backMat, backMat, backMat, exitFrontMat, backMat];

    /**
     * Places a single-sided town sign on the right-hand side of travel direction `pFrom -> pTo`,
     * facing approaching drivers (`+Z` points opposite to travel direction).
     */
    const placeDirectionalSign = (
      pFrom: [number, number],
      pTo: [number, number],
      t: number,
      roadWidth: number,
      isExit: boolean
    ) => {
      const dx = pTo[0] - pFrom[0];
      const dz = pTo[1] - pFrom[1];
      const len = Math.hypot(dx, dz);
      if (len < 2) return;
      const ux = dx / len;
      const uz = dz / len;
      // Right-hand normal of (ux, uz) in XZ with +Y up is (-uz, ux)
      const rx = -uz;
      const rz = ux;
      const off = roadWidth / 2 + 2.4;

      const sx = pFrom[0] + dx * t + rx * off;
      const sz = pFrom[1] + dz * t + rz * off;

      const g = new THREE.Group();
      g.position.set(sx, getTerrainHeight(sx, sz), sz);
      // Local +Z faces (-ux, -uz), directly toward drivers moving along (ux, uz)
      g.rotation.y = Math.atan2(-ux, -uz);

      for (const px of [-1.2, 1.2]) {
        const p = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 3.2, 6), poleMat);
        p.position.set(px, 1.45, 0); // base 0.15 m below ground
        g.add(p);
      }
      const board = new THREE.Mesh(
        new THREE.BoxGeometry(3.6, 1.35, 0.14),
        isExit ? exitBoardMats : entryBoardMats
      );
      board.position.set(0, 2.75, 0);
      g.add(board);
      this.staticScenery.add(g);
    };

    // North-east boundary of ul. Beskidzka (points[0] -> points[1] heads INWARD into Zarzecze)
    placeDirectionalSign(beskidzka.points[0], beskidzka.points[1], 0.08, beskidzka.width, false);
    placeDirectionalSign(beskidzka.points[1], beskidzka.points[0], 0.92, beskidzka.width, true);

    // South-west boundary of ul. Beskidzka (points[last-1] -> points[last] heads OUTWARD from Zarzecze)
    const lastIdx = southWay.points.length - 1;
    placeDirectionalSign(
      southWay.points[lastIdx - 1],
      southWay.points[lastIdx],
      0.55,
      southWay.width,
      true
    );
    placeDirectionalSign(
      southWay.points[lastIdx],
      southWay.points[lastIdx - 1],
      0.45,
      southWay.width,
      false
    );
  }

  private createSignTexture(
    title: string,
    bg: string,
    fg: string,
    crossedOut = false
  ): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 192;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 512, 192);

    ctx.strokeStyle = fg;
    ctx.lineWidth = 10;
    ctx.strokeRect(10, 10, 492, 172);

    ctx.fillStyle = fg;
    ctx.font = '900 68px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(title, 256, 98);

    // Polish E-18a town-exit diagonal red slash (bottom-left to top-right)
    if (crossedOut) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(15, 15, 482, 162);
      ctx.clip();
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 22;
      ctx.beginPath();
      ctx.moveTo(14, 178);
      ctx.lineTo(498, 14);
      ctx.stroke();
      ctx.restore();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private isNearOtherRoad(
    px: number,
    pz: number,
    ownPolyId: string,
    pad: number
  ): boolean {
    for (const r of ROADS) {
      if (r.id.startsWith(`${ownPolyId}-`)) continue;
      if (pointToSegmentDistance(px, pz, r.x1, r.z1, r.x2, r.z2) < r.width / 2 + pad) {
        return true;
      }
    }
    return false;
  }

  private isTooCloseToRoad(x: number, z: number, minClearance: number): boolean {
    for (const r of ROADS) {
      const d = pointToSegmentDistance(x, z, r.x1, r.z1, r.x2, r.z2);
      if (d < r.width / 2 + minClearance) return true;
    }
    return false;
  }

  private isTooCloseToRail(x: number, z: number, minClearance: number): boolean {
    for (const rail of OSM_RAILWAYS) {
      for (let i = 0; i < rail.points.length - 1; i++) {
        const [x1, z1] = rail.points[i];
        const [x2, z2] = rail.points[i + 1];
        if (pointToSegmentDistance(x, z, x1, z1, x2, z2) < minClearance) return true;
      }
    }
    return false;
  }

  private isTooCloseToRiver(x: number, z: number, pad: number): boolean {
    for (const river of BASIN_RIVERS) {
      const clearance = river.width * 0.65 + pad;
      for (let i = 0; i < river.points.length - 1; i++) {
        const [x1, z1] = river.points[i];
        const [x2, z2] = river.points[i + 1];
        if (pointToSegmentDistance(x, z, x1, z1, x2, z2) < clearance) return true;
      }
    }
    return false;
  }

  private isInsideCollider(x: number, z: number, pad: number): boolean {
    for (const c of this.colliders) {
      if (circleBoxContact(x, z, pad, c)) {
        return true;
      }
    }
    return false;
  }

  public update(elapsedTime: number, timeOfDayHours: number, carPos: THREE.Vector3): void {
    // 0. Stream chunked terrain & outer lake-basin chunks around player, animate river flow
    this.streamer.update(carPos.x, carPos.z);
    this.riversAndBridges.update(elapsedTime);

    // 1. Animate Jezioro Żywieckie ripples
    const pos = this.waterMesh.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const bx = this.waterBasePositions[i * 3];
      const bz = this.waterBasePositions[i * 3 + 2];
      pos.setY(i, lakeWaveAt(bx, bz, elapsedTime));
    }
    pos.needsUpdate = true;

    // 2. Bobbing sailboats
    for (const b of this.sailboats) {
      b.group.position.y = b.baseY + Math.sin(elapsedTime * 1.6 + b.phase) * 0.14;
      b.group.rotation.z = Math.sin(elapsedTime * 1.2 + b.phase) * 0.06;
    }

    // 3. Texel-snapped dual-cascade directional shadows (zero shadow shimmer while driving)
    const sunAngle = ((timeOfDayHours - 6) / 24) * Math.PI * 2;
    const sunY = Math.sin(sunAngle);
    const sunX = Math.cos(sunAngle);
    const sunDist = 220;

    this.shadowDir.set(sunX * sunDist, Math.max(25, sunY * sunDist), 85).normalize();
    this.shadowRight.crossVectors(this.worldUp, this.shadowDir).normalize();
    this.shadowUp.crossVectors(this.shadowDir, this.shadowRight).normalize();

    const snapCascade = (light: THREE.DirectionalLight, halfSize: number, mapSize: number) => {
      const texel = (2 * halfSize) / mapSize;
      const rx = Math.floor(carPos.dot(this.shadowRight) / texel) * texel;
      const ry = Math.floor(carPos.dot(this.shadowUp) / texel) * texel;
      const rz = carPos.dot(this.shadowDir);
      this.shadowTarget
        .copy(this.shadowRight)
        .multiplyScalar(rx)
        .addScaledVector(this.shadowUp, ry)
        .addScaledVector(this.shadowDir, rz);
      light.target.position.copy(this.shadowTarget);
      light.position.copy(this.shadowTarget).addScaledVector(this.shadowDir, sunDist);
    };
    snapCascade(this.sunLight, 46, 2048);
    snapCascade(this.farShadowLight, 185, 2048);

    this.sunDisc.position.set(
      carPos.x + sunX * 420,
      carPos.y + sunY * 360,
      carPos.z + 180
    );
    this.sunDisc.visible = sunY > -0.08;

    // 4. Day / Dusk / Night sky & lighting palette
    const dayFactor = THREE.MathUtils.clamp((sunY + 0.12) / 0.55, 0, 1);
    const sunsetFactor = THREE.MathUtils.clamp(1 - Math.abs(sunY - 0.12) / 0.28, 0, 1);

    const skyDay = new THREE.Color(0x7cc4f5);
    const skySunset = new THREE.Color(0xe88b5a);
    const skyNight = new THREE.Color(0x0b1628);

    const skyColor = skyNight
      .clone()
      .lerp(skyDay, dayFactor)
      .lerp(skySunset, sunsetFactor * 0.65);
    this.scene.background = skyColor;
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.copy(skyColor);
    }

    // 5. Update 360° Beskidy horizon skyline (day/night tint, Skrzyczne beacon, Góra Żar lights)
    this.skyline.update(elapsedTime, dayFactor, skyColor, carPos);

    const sunDayCol = new THREE.Color(0xfff7e6);
    const sunSunsetCol = new THREE.Color(0xff9c59);
    const totalSunIntensity = 0.2 + dayFactor * 1.55;
    this.sunLight.color.copy(sunDayCol).lerp(sunSunsetCol, sunsetFactor);
    this.sunLight.intensity = totalSunIntensity * 0.74;
    this.farShadowLight.color.copy(this.sunLight.color);
    this.farShadowLight.intensity = totalSunIntensity * 0.26;

    this.hemiLight.intensity = 0.25 + dayFactor * 0.7;
    this.ambientLight.intensity = 0.14 + dayFactor * 0.22;

    // Night illumination for house windows & streetlamps (pushes above selective bloom threshold)
    const nightGlow = 1 - dayFactor;
    for (const wm of this.windowMaterials) {
      wm.emissiveIntensity = 0.04 + nightGlow * 1.55;
    }
    for (const bm of this.streetLampBulbMats) {
      bm.emissiveIntensity = 0.1 + nightGlow * 3.4;
    }
    this.streetLighting.update(dayFactor, carPos.x, carPos.z);
  }

  public applyWeatherFog(fogCover: number, fogColor: THREE.Color): void {
    this.skyline.setWeatherFog(fogCover, fogColor);
    if (fogCover > 0.55) {
      this.sunDisc.visible = false;
    }
  }
}
