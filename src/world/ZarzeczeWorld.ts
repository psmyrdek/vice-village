import * as THREE from 'three';
import { QUALITY } from '../quality';
import { freezeStatic } from './sceneGraph';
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
  getShoreXAtZ,
  getBridgeDeckHeight,
  getTerrainHeight,
  isOnAnyJunction,
  isPointInFootballPitch,
  isPointInLake,
  pointToSegmentDistance,
  signedLakeDistance,
} from './mapData';
import { SpeedBump, buildRoadNetwork, findBeskidzkaThroughCentre } from './RoadBuilder';
import { basinRoadNetwork } from './roadNetwork';
import { RailTrackStreamer } from './RailroadBuilder';
import { buildPrzegibekScenery } from './PrzegibekScenery';
import { MtbTrailsScenery } from './MtbTrailsBuilder';
import { TRAIL_LIPS } from './mtbTrails';
import { buildZarzeczeEmbankment } from './EmbankmentBuilder';
import { isNearEmbankment } from './zarzeczeEmbankment';
import { RiverBridgeResult, buildRiversAndCoreBridges } from './RiverAndBridgeBuilder';
import { WorldStreamer } from './WorldStreamer';
import { StreamScheduler } from './StreamScheduler';
import { createTerrainMaterial } from './TerrainMaterial';
import { TreeInstance, buildTreeMeshes, pickTreeSpecies } from './TreeBuilder';
import { createWaterMaterial } from './ProceduralSurfaces';
import { registerLakeWaterPlane } from './lakeWater';
import realTrees from './zarzeczeTrees.json';

/** LiDAR crowns (scripts/bake-lidar.mjs): [x, z, conifer (1) or deciduous (0), height m, crown radius m] */
const REAL_TREES = realTrees as Array<[number, number, number, number, number]>;
import { buildZarzeczeBuildings } from './BuildingBuilder';
import { StreetSignInfo, buildStreetSigns, findJunctionSigns } from './StreetSigns';
import { buildFootballPitch } from './FootballPitchBuilder';
import { BeskidySkylineResult, buildBeskidySkyline } from './BeskidySkyline';

interface Sailboat {
  group: THREE.Group;
  baseY: number;
  phase: number;
}

/** Street-lamp PointLights kept on the mobile tier (the desktop tier lights all ten lamps). */
const MOBILE_LAMP_LIGHTS = 4;

export class ZarzeczeWorld {
  // Sky/sun palette (read-only; update() mixes them into one scratch color per frame)
  private static readonly SKY_DAY = new THREE.Color(0x7cc4f5);
  private static readonly SKY_SUNSET = new THREE.Color(0xe88b5a);
  private static readonly SKY_NIGHT = new THREE.Color(0x0b1628);
  private static readonly SUN_DAY = new THREE.Color(0xfff7e6);
  private static readonly SUN_SUNSET = new THREE.Color(0xff9c59);
  private readonly skyColorScratch = new THREE.Color(0x7cc4f5);
  public readonly group = new THREE.Group();
  public readonly colliders: ColliderBox[] = [];
  public readonly speedBumps: SpeedBump[] = [];
  /** Street name posts of the Zarzecze core (debug read-out). */
  public streetSigns: StreetSignInfo[] = [];

  private waterMesh!: THREE.Mesh;
  private lakeWaveUniform: { value: number } | null = null;
  private sailboats: Sailboat[] = [];
  private windowMaterials: THREE.MeshStandardMaterial[] = [];
  private streetLampBulbMats: THREE.MeshStandardMaterial[] = [];
  /** Street-lamp PointLights (daytime: `.visible = false`, see update()). */
  readonly streetPointLights: THREE.PointLight[] = [];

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
  private farShadowFrame = 0;
  /** Where the lit street lamps stand. The mobile tier moves a few lights between them. */
  private readonly lampLightSpots: THREE.Vector3[] = [];
  /** Where the lit street lamps hang (core): people out after dark keep to these. */
  get lampSpots(): readonly THREE.Vector3[] {
    return this.lampLightSpots;
  }
  private readonly lampSpotOrder: number[] = [];
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private skyline!: BeskidySkylineResult;
  private streamer!: WorldStreamer;
  /** Every lazy build of the world (tiles, chunks, the trails' scenery) runs through this. */
  public readonly scheduler = new StreamScheduler();
  /** MTB trails from Przełęcz Przegibek: ribbons, forest, trailhead (MtbTrailsBuilder.ts). */
  public trails!: MtbTrailsScenery;
  /** Railway line 139: track, overhead line, crossings and halts, streamed (RailroadBuilder.ts). */
  public rail!: RailTrackStreamer;
  private riversAndBridges!: RiverBridgeResult;
  private scene: THREE.Scene;

  constructor(scene: THREE.Scene, initX = 0, initZ = 0) {
    this.scene = scene;
    this.setupLights();
    this.buildTerrain(initX, initZ);
  }

  /**
   * Builds the Zarzecze core scenery in small frame-yielded slices so the loading screen
   * spinner and progress bar stay smooth on mobile CPUs instead of freezing in one long task.
   */
  public async buildScenery(
    yieldFrame: () => Promise<void>,
    onProgress?: (fraction: number) => void
  ): Promise<void> {
    this.skyline = buildBeskidySkyline();
    this.group.add(this.skyline.group);
    this.buildLakeAndMarina();
    this.riversAndBridges = buildRiversAndCoreBridges();
    this.group.add(this.riversAndBridges.group);
    const przegibek = buildPrzegibekScenery();
    this.group.add(przegibek.group);
    this.colliders.push(...przegibek.colliders);
    onProgress?.(0.2);
    await yieldFrame();

    // The MTB trails down from the pass: their ribbons follow the terrain tiles' detail, their
    // trees and posts are solid (getActiveColliders), their jump lips hop like speed bumps
    this.trails = new MtbTrailsScenery(this.scheduler);
    this.group.add(this.trails.group);
    this.streamer.onTileLod = (cx, cz, lod) => this.trails.setTileLod(cx, cz, lod);
    this.streamer.forEachTile((cx, cz, lod) => this.trails.setTileLod(cx, cz, lod));
    for (const lip of TRAIL_LIPS) this.speedBumps.push({ x: lip.x, z: lip.z, radius: lip.radius });
    onProgress?.(0.45);
    await yieldFrame();

    // The wał between Zarzecze and the lake, roads & railroad
    this.group.add(buildZarzeczeEmbankment());
    this.buildRoads();
    this.buildRailroad();
    onProgress?.(0.68);
    await yieldFrame();

    this.buildBuildings();
    // Boisko przy ul. Sportowej — turf, goals, fences, dugouts, bleachers, floodlights
    const pitch = buildFootballPitch();
    this.group.add(pitch.group);
    this.colliders.push(...pitch.colliders);
    this.windowMaterials.push(...pitch.lightMaterials);
    onProgress?.(0.84);
    await yieldFrame();

    this.buildStreetLamps();
    this.buildTrees();
    this.buildStreetNameSigns();
    this.buildTownSigns();
    this.freezeStaticScenery();
    onProgress?.(1);
  }

  /** Number of streaming jobs (tiles, chunks, trails scenery) still queued. */
  public get terrainQueueRemaining(): number {
    return this.scheduler.size;
  }

  /** Runs streaming jobs for up to `budgetMs` ms (loading screen); returns how many remain. */
  public drainInitialTerrain(budgetMs: number): number {
    return this.scheduler.runFor(budgetMs);
  }

  /**
   * The frame's streaming work (StreamScheduler): within its own budget, or `budgetMs` while
   * the view is masked for a jump.
   */
  /** A jump runs: streamed content is put in place at once instead of rising into view. */
  public setInstantAppear(on: boolean): void {
    this.streamer.instantAppear = on;
  }

  public stream(budgetMs?: number): void {
    this.scheduler.run(budgetMs);
  }

  /**
   * Whether the world around (x, z) is built far enough to be shown: no tile, chunk or trails
   * job and no chunk download left within `radius` m. A masked jump waits for this before it
   * reveals the view (what lies farther is past the fog, and streams in after).
   */
  public isReadyAround(x: number, z: number, radius: number): boolean {
    if (this.streamer.downloadsWithin(x, z, radius) > 0) return false;
    return this.scheduler.pendingWithin(x, z, radius) === 0;
  }

  /**
   * Everything built above stays where it is, apart from the few things listed here, so
   * three.js need not recompute its matrices every frame (see sceneGraph.ts). Anything
   * added to the group later that moves must be left out the same way.
   */
  private freezeStaticScenery(): void {
    const moving = new Set<THREE.Object3D>([
      this.skyline.group, // follows the player
      this.streamer.group, // tiles and chunks come and go; each is frozen as it is built
      this.rail.group, // the railway's cells too (their barrier booms move)
      this.waterMesh,
      ...this.sailboats.map((b) => b.group), // bob on the waves
      ...this.streetPointLights, // the mobile tier moves them between lamps
    ]);
    for (const child of this.group.children) {
      if (!moving.has(child)) freezeStatic(child);
    }
  }

  /**
   * Returns only colliders near (x, z) from Zarzecze core + currently loaded streamed chunks,
   * keeping per-frame collision checks lightweight across the entire lake basin.
   */
  public getActiveColliders(x: number, z: number, out: ColliderBox[] = []): ColliderBox[] {
    const pad = 160;
    out.length = 0;
    for (const c of this.colliders) {
      if (c.maxX >= x - pad && c.minX <= x + pad && c.maxZ >= z - pad && c.minZ <= z + pad) {
        out.push(c);
      }
    }
    this.trails.collect(x, z, pad, out);
    this.rail.collect(x, z, pad, out);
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
    this.sunLight.shadow.mapSize.width = QUALITY.nearShadowMapSize;
    this.sunLight.shadow.mapSize.height = QUALITY.nearShadowMapSize;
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
    this.farShadowLight.shadow.mapSize.width = QUALITY.farShadowMapSize;
    this.farShadowLight.shadow.mapSize.height = QUALITY.farShadowMapSize;
    // Redrawn every n-th frame on the mobile tier (see update()); three keeps the map and
    // its matrix from the last redraw, so the shadows stay where they were drawn.
    this.farShadowLight.shadow.autoUpdate = QUALITY.farShadowInterval <= 1;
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

  private buildTerrain(initX: number, initZ: number): void {
    // Chunked LOD terrain & on-demand outer lake-basin streaming (800 m tiles)
    this.streamer = new WorldStreamer(createTerrainMaterial(), this.scheduler, initX, initZ);
    this.group.add(this.streamer.group);
  }

  private buildLakeAndMarina(): void {
    // Full Jezioro Żywieckie water plane covering X: [-400, 4400], Z: [-3300, 2800] at y = -0.35
    // Naturally clips against the closed shoreline terrain all around Zarzecze, Tresna, Oczków & Żywiec!
    const waterW = 4800;
    const waterD = 6100;
    // 10 m columns: the plane's north edge follows the dam line closely enough that its bend at
    // the spillway (up to 59 m of z over 32 m of x) leaves no water over the chute below it
    const waterGeo = new THREE.PlaneGeometry(waterW, waterD, 480, 64);
    waterGeo.rotateX(-Math.PI / 2);
    // Stop the plane at the downstream face of Zapora w Tresnej: the Soła valley below the dam
    // lies lower than this lake and must not show its water
    const wp = waterGeo.attributes.position;
    for (let i = 0; i < wp.count; i++) {
      const wx = wp.getX(i) + 2000;
      const northEdge = damLineZ(wx) + 250; // local z of the dam line (plane centred at z = -250)
      if (wp.getZ(i) < northEdge) wp.setZ(i, northEdge);
    }

    // Ripples and sky reflection are generated in the shader (ProceduralSurfaces.ts).
    // The long swell (lakeWaveAt) runs in the vertex shader on the game clock, so the
    // whole plane no longer has to be rewritten and re-uploaded from the CPU each frame.
    const waterMat = createWaterMaterial({
      color: 0x1b7fa3,
      roughness: 0.18,
      metalness: 0.42,
      transparent: true,
      opacity: 0.88,
    }, { lakeWaves: true });
    this.lakeWaveUniform = (waterMat.userData.waveTime ?? null) as { value: number } | null;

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
    this.group.add(this.waterMesh);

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
    this.group.add(pierDeck);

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
    this.group.add(ramp);

    // Pier posts & mooring bollards, only where the deck is level over the water
    for (let x = HALNY_PIER.xStart + 4; x <= HALNY_PIER.xEnd - 2; x += 10) {
      if (getPierDeckHeight(x) > PIER_DECK_Y + 0.01) continue;
      for (const zOff of [-hw + 0.35, hw - 0.35]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 1.8, 7), postMat);
        post.position.set(x, -0.1, pierZ + zOff);
        this.group.add(post);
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
    this.group.add(group);
    this.colliders.push(...colliders);
    this.speedBumps.push(...speedBumps);
    // The streamed basin's road network (its junctions) is laid out once, here during loading,
    // instead of inside the first chunk that streams in
    basinRoadNetwork();
  }

  /** Line 139 across the whole map, streamed per 800 m cell like the chunks (RailroadBuilder.ts). */
  private buildRailroad(): void {
    this.rail = new RailTrackStreamer(this.scheduler);
    this.group.add(this.rail.group);
    // Plan the cells around where the streamer was told the mover is (spawn or resumed spot)
    this.rail.update(this.scheduler.moverX, this.scheduler.moverZ);
  }

  private buildBuildings(): void {
    const buildingsResult = buildZarzeczeBuildings(OSM_BUILDINGS, ROADS, LANDMARKS);
    this.group.add(buildingsResult.group);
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

    const lampCoords: Array<{ x: number; z: number; nx: number; nz: number; light: boolean; base: number | null }> = [];
    const targetPolys = OSM_POLYLINES.filter(
      (p) => p.name.includes('Beskidzka') || p.name.includes('Wyszyńskiego')
    );

    let lampCounter = 0;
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
          // On a bridge the lamp stands on the deck's edge behind the railing, not in the river below
          const deck = getBridgeDeckHeight(x1 + ux * d, z1 + uz * d);
          const o = deck !== null ? poly.width / 2 + 0.6 : off;
          const px = x1 + ux * d + nx * o;
          const pz = z1 + uz * d + nz * o;

          // Never place inside another road segment
          if (this.isNearOtherRoad(px, pz, poly.id, 1.2)) continue;

          lampCoords.push({
            x: px,
            z: pz,
            nx,
            nz,
            light: lampCounter % 3 === 0,
            base: deck,
          });
          lampCounter++;
        }
      }
    }

    const poleGeo = new THREE.CylinderGeometry(0.1, 0.14, 6.8, 6);
    const bulbGeo = new THREE.BoxGeometry(0.65, 0.22, 0.35);

    // All lamps as two InstancedMeshes (was one Mesh + one bulb material each):
    // ~280 draw calls in the main pass and ~140 per shadow cascade become 2 and 1.
    const poleMesh = new THREE.InstancedMesh(poleGeo, poleMat, lampCoords.length);
    const bulbMat = new THREE.MeshStandardMaterial({
      color: 0xfff7d6,
      emissive: 0xffd27d,
      emissiveIntensity: 0.1,
    });
    this.streetLampBulbMats.push(bulbMat);
    const bulbMesh = new THREE.InstancedMesh(bulbGeo, bulbMat, lampCoords.length);
    poleMesh.castShadow = true;
    const lampM = new THREE.Matrix4();

    for (let li = 0; li < lampCoords.length; li++) {
      const lc = lampCoords[li];
      const baseY = lc.base ?? getTerrainHeight(lc.x, lc.z);
      lampM.makeTranslation(lc.x, baseY + 3.4 - 0.15, lc.z); // sunk so the base never floats on a slope
      poleMesh.setMatrixAt(li, lampM);
      lampM.makeTranslation(lc.x - lc.nx * 0.45, baseY + 6.75, lc.z - lc.nz * 0.45);
      bulbMesh.setMatrixAt(li, lampM);

      if (lc.light) {
        const spot = new THREE.Vector3(lc.x - lc.nx * 0.6, baseY + 6.2, lc.z - lc.nz * 0.6);
        this.lampLightSpots.push(spot);
        // Every light in the scene is evaluated for every lit pixel. The mobile tier keeps
        // MOBILE_LAMP_LIGHTS of them and moves those to the lamps nearest the player.
        if (QUALITY.name === 'mobile' && this.streetPointLights.length >= MOBILE_LAMP_LIGHTS) continue;
        const pl = new THREE.PointLight(0xffcf7a, 0, 36, 1.6);
        pl.position.copy(spot);
        this.group.add(pl);
        this.streetPointLights.push(pl);
      }
    }
    poleMesh.instanceMatrix.needsUpdate = true;
    bulbMesh.instanceMatrix.needsUpdate = true;
    poleMesh.computeBoundingSphere();
    bulbMesh.computeBoundingSphere();
    this.group.add(poleMesh, bulbMesh);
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

    // Spatial grid over ROADS & colliders so the 6 000+ tree checks run in O(N) instead of O(N²)
    const GRID_CELL = 32;
    const roadGrid = new Map<string, typeof ROADS>();
    for (const r of ROADS) {
      const pad = r.width * 0.5 + 7.5;
      const gx0 = Math.floor((Math.min(r.x1, r.x2) - pad) / GRID_CELL);
      const gx1 = Math.floor((Math.max(r.x1, r.x2) + pad) / GRID_CELL);
      const gz0 = Math.floor((Math.min(r.z1, r.z2) - pad) / GRID_CELL);
      const gz1 = Math.floor((Math.max(r.z1, r.z2) + pad) / GRID_CELL);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const k = `${gx},${gz}`;
          let list = roadGrid.get(k);
          if (!list) {
            list = [];
            roadGrid.set(k, list);
          }
          list.push(r);
        }
      }
    }
    const colliderGrid = new Map<string, ColliderBox[]>();
    const indexCollider = (c: ColliderBox): void => {
      const pad = 3.0;
      const gx0 = Math.floor((c.minX - pad) / GRID_CELL);
      const gx1 = Math.floor((c.maxX + pad) / GRID_CELL);
      const gz0 = Math.floor((c.minZ - pad) / GRID_CELL);
      const gz1 = Math.floor((c.maxZ + pad) / GRID_CELL);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const k = `${gx},${gz}`;
          let list = colliderGrid.get(k);
          if (!list) {
            list = [];
            colliderGrid.set(k, list);
          }
          list.push(c);
        }
      }
    };
    for (const c of this.colliders) indexCollider(c);

    // Real trees: crowns found in the GUGiK LiDAR surface model and orthophoto
    // (scripts/bake-lidar.mjs → zarzeczeTrees.json), with their measured height and crown size,
    // so woods, stream gullies and garden trees stand where they do in Zarzecze.
    for (const [x, z, conifer, height, crown] of REAL_TREES) {
      const lakeDist = signedLakeDistance(x, z);
      if (lakeDist > -8) continue;
      if (isNearEmbankment(x, z, 2.5)) continue;
      if (isPointInFootballPitch(x, z, 6)) continue;
      // Junction corners (core and streamed) reach past both roads' edges with their fillets
      if (isOnAnyJunction(x, z, 3)) continue;
      const cellKey = `${Math.floor(x / GRID_CELL)},${Math.floor(z / GRID_CELL)}`;
      const nearRoads = roadGrid.get(cellKey);
      if (nearRoads) {
        let hitRoad = false;
        for (const r of nearRoads) {
          if (pointToSegmentDistance(x, z, r.x1, r.z1, r.x2, r.z2) < r.width / 2 + 7.5) {
            hitRoad = true;
            break;
          }
        }
        if (hitRoad) continue;
      }
      if (this.isTooCloseToRail(x, z, 6.5)) continue;
      if (this.isTooCloseToRiver(x, z, 3.0)) continue;
      const nearCols = colliderGrid.get(cellKey);
      if (nearCols) {
        let hitCol = false;
        for (const c of nearCols) {
          if (x >= c.minX - 3.0 && x <= c.maxX + 3.0 && z >= c.minZ - 3.0 && z <= c.maxZ + 3.0) {
            hitCol = true;
            break;
          }
        }
        if (hitCol) continue;
      }

      const species = pickTreeSpecies(x, z, {
        conifer: conifer === 1,
        nearWater: lakeDist > -45 || this.isTooCloseToRiver(x, z, 20),
        nearBuilding: gardenCells.has(`${Math.floor(x / GARDEN_CELL)},${Math.floor(z / GARDEN_CELL)}`),
      });
      trees.push({ x, y: getTerrainHeight(x, z), z, species, h: height, crown });

      // Only trees the car can reach need a collider
      if (
        x >= WORLD_BOUNDS.minX - 20 &&
        x <= WORLD_BOUNDS.maxX + 20 &&
        z >= WORLD_BOUNDS.minZ - 20 &&
        z <= WORLD_BOUNDS.maxZ + 20
      ) {
        const half = species === 'oak' || species === 'willow' ? 0.7 : species === 'birch' || species === 'apple' ? 0.35 : 0.5;
        const box: ColliderBox = {
          minX: x - half,
          maxX: x + half,
          minZ: z - half,
          maxZ: z + half,
          label: 'Drzewo',
        };
        this.colliders.push(box);
        indexCollider(box);
      }
    }

    // One instanced mesh per species variant (spruce, pine, birch, oak, lime, poplar, willow, apple)
    for (const mesh of buildTreeMeshes(trees)) {
      this.group.add(mesh);
    }
  }

  /**
   * Classic Polish "ZARZECZE" entry (E-17a) and crossed-out exit (E-18a) signs positioned
   * dynamically on the north-east and south-west boundaries of real ul. Beskidzka.
   */
  /**
   * Street name plates at the junctions of the core. Built after the buildings and trees,
   * whose colliders a post must not stand in; the posts are solid themselves.
   */
  private buildStreetNameSigns(): void {
    // Carriageways, tracks, rivers and pavements are checked inside (roadClearance.ts)
    const solids = this.colliders.slice();
    const spots = findJunctionSigns(OSM_POLYLINES, (x, z) =>
      isPointInLake(x, z) ||
      signedLakeDistance(x, z) > -3 ||
      getBridgeDeckHeight(x, z) !== null ||
      isPointInFootballPitch(x, z, 2) ||
      solids.some((c) => x > c.minX - 0.6 && x < c.maxX + 0.6 && z > c.minZ - 0.6 && z < c.maxZ + 0.6)
    );
    const built = buildStreetSigns(spots);
    if (!built) return;
    this.group.add(built.mesh);
    this.colliders.push(...built.colliders);
    this.streetSigns = built.info;
  }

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
      this.group.add(g);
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

  /** True while the streamed world around the player is still loading. */
  /** Every street name post that exists right now: the core's and the loaded chunks'. */
  public getStreetSigns(): StreetSignInfo[] {
    return [...this.streetSigns, ...this.streamer.getStreamedSigns()];
  }

  /** Debug audit: the core's posts and every chunk's, loaded or not (`chunk` = 'core' or its key). */
  public async auditStreetSigns(): Promise<Array<StreetSignInfo & { chunk: string }>> {
    return [...this.streetSigns.map((s) => ({ ...s, chunk: 'core' })), ...(await this.streamer.allChunkSigns())];
  }

  public get isStreaming(): boolean {
    return this.streamer.busy;
  }

  public update(elapsedTime: number, timeOfDayHours: number, carPos: THREE.Vector3): void {
    // 0. Plan chunked terrain & outer lake-basin chunks around player (built by stream()), animate river flow
    const fog = this.scene.fog;
    const reach = fog instanceof THREE.Fog ? fog.far : 620;
    this.streamer.fogReach = reach;
    this.scheduler.fogReach = reach;
    this.streamer.update(carPos.x, carPos.z);
    this.rail?.update(carPos.x, carPos.z);
    this.riversAndBridges.update(elapsedTime);

    // 1. Animate Jezioro Żywieckie ripples (vertex shader; game clock so it stays in
    // lockstep with the CPU lakeWaveAt the boats and swimmers stand on)
    if (this.lakeWaveUniform) this.lakeWaveUniform.value = elapsedTime;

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
    snapCascade(this.sunLight, 46, QUALITY.nearShadowMapSize);
    // The far cascade covers 370 m of trees, houses and traffic: on the mobile tier it is
    // redrawn every few frames only. The light moves with its map (never between redraws),
    // so the shadow matrix and the map always belong together.
    if (QUALITY.farShadowInterval <= 1) {
      snapCascade(this.farShadowLight, 185, QUALITY.farShadowMapSize);
    } else if (this.farShadowFrame++ % QUALITY.farShadowInterval === 0) {
      snapCascade(this.farShadowLight, 185, QUALITY.farShadowMapSize);
      this.farShadowLight.shadow.needsUpdate = true;
    }

    this.sunDisc.position.set(
      carPos.x + sunX * 420,
      carPos.y + sunY * 360,
      carPos.z + 180
    );
    this.sunDisc.visible = sunY > -0.08;

    // 4. Day / Dusk / Night sky & lighting palette (module-level palette constants + one
    // scratch color: this runs every frame and must not allocate)
    const dayFactor = THREE.MathUtils.clamp((sunY + 0.12) / 0.55, 0, 1);
    const sunsetFactor = THREE.MathUtils.clamp(1 - Math.abs(sunY - 0.12) / 0.28, 0, 1);

    const skyColor = this.skyColorScratch
      .copy(ZarzeczeWorld.SKY_NIGHT)
      .lerp(ZarzeczeWorld.SKY_DAY, dayFactor)
      .lerp(ZarzeczeWorld.SKY_SUNSET, sunsetFactor * 0.65);
    this.scene.background = skyColor;
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.copy(skyColor);
    }

    // 5. Update 360° Beskidy horizon skyline (day/night tint, Skrzyczne beacon, Góra Żar lights)
    this.skyline.update(elapsedTime, dayFactor, skyColor, carPos);

    const totalSunIntensity = 0.2 + dayFactor * 1.55;
    this.sunLight.color.copy(ZarzeczeWorld.SUN_DAY).lerp(ZarzeczeWorld.SUN_SUNSET, sunsetFactor);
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
    // Daylight: switch the lamp PointLights off entirely instead of running them at
    // intensity 0 — three skips inactive lights when shading every fragment. Both the
    // all-lamps-on and all-lamps-off shader variants are compiled at boot (prewarm in
    // main.ts), so dusk flips `.visible` without a recompile hitch.
    const lampsOn = nightGlow > 0.001;
    const pooled = this.streetPointLights.length < this.lampLightSpots.length;
    if (pooled && lampsOn) {
      // Nearest lit lamps first. A lamp's light reaches 36 m, so one that is handed over
      // far from the player (dimmed to nothing by then) changes no visible pixel.
      const spots = this.lampLightSpots;
      const order = this.lampSpotOrder;
      if (order.length !== spots.length) for (let i = 0; i < spots.length; i++) order[i] = i;
      order.sort((a, b) => spots[a].distanceToSquared(carPos) - spots[b].distanceToSquared(carPos));
    }
    for (let i = 0; i < this.streetPointLights.length; i++) {
      const pl = this.streetPointLights[i];
      pl.visible = lampsOn;
      pl.intensity = nightGlow * 32;
      if (pooled && lampsOn) {
        const spot = this.lampLightSpots[this.lampSpotOrder[i]];
        pl.position.copy(spot);
        pl.intensity *= 1 - THREE.MathUtils.smoothstep(spot.distanceTo(carPos), 85, 125);
      }
    }
  }

  /** Parts the debug feature switches reach into (src/debug/gameFeatures.ts). */
  public debugParts() {
    return {
      streamer: this.streamer,
      scheduler: this.scheduler,
      defaultBudgetMs: QUALITY.streamBudgetMs,
      trails: this.trails,
      skyline: this.skyline,
      sunLight: this.sunLight,
      farShadowLight: this.farShadowLight,
      streetPointLights: this.streetPointLights,
    };
  }

  public applyWeatherFog(fogCover: number, fogColor: THREE.Color): void {
    this.skyline.setWeatherFog(fogCover, fogColor);
    if (fogCover > 0.55) {
      this.sunDisc.visible = false;
    }
  }
}
