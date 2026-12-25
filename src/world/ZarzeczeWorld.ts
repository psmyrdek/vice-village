import { dustWithSnow } from './SnowCover';
import { sunSouth } from './SunPath';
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
  registerJunctionLayout,
  FOOTBALL_PITCH,
} from './mapData';
import { SpeedBump, ZARZECZE_CENTRUM_SHELTER, buildRoadNetwork } from './RoadBuilder';
import {
  bindSpeedBumps,
  buildCoreFurniture,
  furnitureGlowMaterials,
  furnitureStandIns,
  getLampSpots,
  getLampSpotsNear,
} from './StreetFurniture';
import { basinRoadNetwork } from './roadNetwork';
import { islandStandIns, roadIslands } from './roadIslands';
import { RailTrackStreamer } from './RailroadBuilder';
import { buildPrzegibekScenery } from './PrzegibekScenery';
import { FunicularCars, zarAreas, zarWaterMaterial } from './ZarScenery';
import { skrzyczneAreas } from './SkrzyczneScenery';
import { kocierzAreas } from './KocierzScenery';
import { SummitScenery, summitMaterials, summitStandIns } from './summitParts';
import { MtbTrailsScenery } from './MtbTrailsBuilder';
import { TRAIL_LIPS } from './mtbTrails';
import { buildZarzeczeEmbankment } from './EmbankmentBuilder';
import { type TavernTerrace, TERRACE_HOURS, buildTavernTerrace, isNearTavern, isTavernBuilding } from './tavernTerrace';
import { isNearEmbankment } from './zarzeczeEmbankment';
import { isInSchoolGround } from './schoolGround';
import { type SchoolGround, buildSchoolGround } from './SchoolGroundBuilder';
import { RiverBridgeResult, buildRiversAndCoreBridges } from './RiverAndBridgeBuilder';
import { WorldStreamer } from './WorldStreamer';
import { StreamScheduler } from './StreamScheduler';
import { GroundShade, registerCrown } from './GroundShade';
import { createTerrainMaterial } from './TerrainMaterial';
import { TreeInstance, pickTreeSpecies } from './TreeBuilder';
import { TreeLodSet, buildTreeLodSet, updateTreeLodVisibility } from './TreeLod';
import { createWaterMaterial } from './ProceduralSurfaces';
import { registerLakeWaterPlane } from './lakeWater';
import { terrainData } from './terrainData';

/** LiDAR crowns (scripts/bake-lidar.mjs): [x, z, conifer (1) or deciduous (0), height m, crown radius m] */
const REAL_TREES = terrainData().trees;
import { buildZarzeczeBuildings } from './BuildingBuilder';
import { StreetSignInfo, buildStreetSigns, findJunctionSigns } from './StreetSigns';
import { buildFootballPitch } from './FootballPitchBuilder';
import { DistantReliefResult, buildDistantRelief } from './DistantRelief';
import { ForestStreamer } from './ForestStreamer';

interface Sailboat {
  group: THREE.Group;
  baseY: number;
  phase: number;
}

/**
 * Street-lamp PointLights, moved every frame to the lamps nearest the player (every light in the
 * scene is evaluated for every lit pixel, so there is a fixed pool, not one light per lamp).
 */
const LAMP_LIGHTS = QUALITY.name === 'mobile' ? 4 : 10;
/** Lamps farther than this are never lit (their light would not reach the player's view). */
const LAMP_LIGHT_REACH = 125;
/** A pooled light's colour, reach and decay on a street lamp, and on a floodlight mast. */
const LAMP_LIGHT = { color: 0xffcf7a, distance: 36, decay: 1.6 };
const FLOODLIGHT = { color: 0xeaf1ff, distance: 130, decay: 1.2 };
const FLOODLIGHT_GAIN = 4;

export class ZarzeczeWorld {
  // Sky/sun palette (read-only; update() mixes them into one scratch color per frame)
  private static readonly SKY_DAY = new THREE.Color(0x91c3e6);
  private static readonly SKY_SUNSET = new THREE.Color(0xf28a52);
  private static readonly SKY_NIGHT = new THREE.Color(0x142946);
  private static readonly SUN_DAY = new THREE.Color(0xffedce);
  private static readonly SUN_LOW = new THREE.Color(0xffaa61);
  private static readonly SKY_FILL = new THREE.Color(0x8cbeff);
  private static readonly BLUE_HOUR = new THREE.Color(0x799eea);
  private static readonly GROUND_DAY = new THREE.Color(0xb48858);
  private static readonly GROUND_NIGHT = new THREE.Color(0x655343);
  private static readonly SUN_SUNSET = new THREE.Color(0xff9c59);
  private readonly skyColorScratch = new THREE.Color(0x91c3e6);
  public readonly group = new THREE.Group();
  public readonly colliders: ColliderBox[] = [];
  public readonly speedBumps: SpeedBump[] = [];
  /** Street name posts of the Zarzecze core (debug read-out). */
  public streetSigns: StreetSignInfo[] = [];

  private waterMesh!: THREE.Mesh;
  private lakeWaveUniform: { value: number } | null = null;
  private sailboats: Sailboat[] = [];
  private windowMaterials: THREE.MeshStandardMaterial[] = [];
  /** Scenery of the two mountain roads' ends (ZarScenery.ts, KocierzScenery.ts) and the funicular's cars. */
  public summits!: SummitScenery;
  public funicular!: FunicularCars;
  private terrace: TavernTerrace | null = null;
  private terraceClock = 0;
  /** The school's courts and track (the basketball round swings its nets). */
  public schoolGround: SchoolGround | null = null;
  /** The football match on the marina's screen. */
  public get matchScreen(): TavernTerrace['screen'] | null {
    return this.terrace?.screen ?? null;
  }
  private streetLampBulbMats: THREE.MeshStandardMaterial[] = [];
  /** Street-lamp PointLights (intensity 0 by day, see update()). */
  readonly streetPointLights: THREE.PointLight[] = [];

  // Lighting & Sky (dual-cascade texel-snapped sun shadows: near crisp + far basin)
  private sunLight!: THREE.DirectionalLight;
  private farShadowLight!: THREE.DirectionalLight;
  private hemiLight!: THREE.HemisphereLight;
  private ambientLight!: THREE.AmbientLight;
  private readonly shadowDir = new THREE.Vector3();
  private readonly shadowRight = new THREE.Vector3();
  private readonly shadowUp = new THREE.Vector3();
  private readonly shadowTarget = new THREE.Vector3();
  private farShadowFrame = 0;
  /** Where the street lamps hang (core and loaded chunks): people out after dark keep to these. */
  get lampSpots(): readonly THREE.Vector3[] {
    return getLampSpots();
  }
  private readonly lampNear: THREE.Vector3[] = [];
  private readonly lampDist: number[] = [];
  private readonly lampOrder: number[] = [];
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private skyline!: DistantReliefResult;
  private forest!: ForestStreamer;
  /** Unified LOD tree set for the Zarzecze core (same pipeline as ForestStreamer). */
  private coreTrees: TreeLodSet | null = null;
  private lastCoreTreeCamX = Number.NaN;
  private lastCoreTreeCamZ = Number.NaN;
  /** Camera position of the frame (forest levels of detail); the mover's until main.ts sets it. */
  public readonly viewPos = new THREE.Vector3(Number.NaN, 0, 0);
  private streamer!: WorldStreamer;
  /** Every lazy build of the world (tiles, chunks, the trails' scenery) runs through this. */
  private readonly groundShade = new GroundShade();
  public readonly scheduler = new StreamScheduler();
  /** MTB trails from Przełęcz Przegibek: ribbons, forest, trailhead (MtbTrailsBuilder.ts). */
  public trails!: MtbTrailsScenery;
  /** Railway line 139: track, overhead line, crossings and halts, streamed (RailroadBuilder.ts). */
  public rail!: RailTrackStreamer;
  private riversAndBridges!: RiverBridgeResult;
  private scene: THREE.Scene;

  constructor(scene: THREE.Scene, initX = 0, initZ = 0) {
    this.scene = scene;
    freezeStatic(this.group); // empty fixed parent, moving children added below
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
    this.skyline = buildDistantRelief();
    this.group.add(this.skyline.group);
    this.buildLakeAndMarina();
    this.riversAndBridges = buildRiversAndCoreBridges();
    this.group.add(this.riversAndBridges.group);
    const przegibek = buildPrzegibekScenery();
    this.group.add(przegibek.group);
    this.streamer.registerStaticBatches(przegibek.group);
    this.colliders.push(...przegibek.colliders);
    // Góra Żar and Przełęcz Kocierska: built when the mover comes near them (summitParts.ts)
    this.summits = new SummitScenery(this.scheduler, [...zarAreas(), ...kocierzAreas(), ...skrzyczneAreas()]);
    this.funicular = new FunicularCars();
    this.group.add(this.summits.group, this.funicular.group, summitStandIns(zarWaterMaterial()));
    const lit = summitMaterials();
    this.windowMaterials.push(lit.window);
    this.streetLampBulbMats.push(lit.bulb);
    onProgress?.(0.2);
    await yieldFrame();

    // The MTB trails down from the pass: their ribbons follow the terrain tiles' detail, their
    // trees and posts are solid (getActiveColliders), their jump lips hop like speed bumps
    this.trails = new MtbTrailsScenery(this.scheduler);
    this.group.add(this.trails.group);
    // Woods and measured trees everywhere outside the core, solid like the core's (ForestStreamer.ts)
    this.forest = new ForestStreamer(this.scheduler);
    freezeStatic(this.forest.group); // fixed parent and prewarm meshes, before tiles arrive
    this.group.add(this.forest.group);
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
    // The Tawerna's terrace: tables and a screen with a football match
    this.terrace = buildTavernTerrace();
    this.group.add(this.terrace.group);
    this.colliders.push(...this.terrace.colliders);
    this.windowMaterials.push(...this.terrace.lightMaterials);
    this.schoolGround = buildSchoolGround();
    this.group.add(this.schoolGround.group);
    this.colliders.push(...this.schoolGround.colliders);
    onProgress?.(0.84);
    await yieldFrame();

    this.buildStreetFurniture();
    this.buildTrees();
    this.buildStreetNameSigns();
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
    if (this.forest) this.forest.instantAppear = on;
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
      this.forest.group, // forest tiles likewise
      this.rail.group, // the railway's cells too (their barrier booms move)
      this.summits.group, // areas are frozen as they are built
      this.funicular.group, // its two cars run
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
  /** Solid boxes of the streamed chunks around (x, z) (their houses among them): Vegetation's masks. */
  public getStreamedSolids(x: number, z: number): ColliderBox[] {
    return this.streamer.getStreamedColliders(x, z);
  }

  public getActiveColliders(x: number, z: number, out: ColliderBox[] = []): ColliderBox[] {
    const pad = 160;
    out.length = 0;
    for (const c of this.colliders) {
      if (c.disabled) continue;
      if (c.maxX >= x - pad && c.minX <= x + pad && c.maxZ >= z - pad && c.minZ <= z + pad) {
        out.push(c);
      }
    }
    this.trails.collect(x, z, pad, out);
    this.forest.collect(x, z, pad, out);
    this.rail.collect(x, z, pad, out);
    this.summits.collect(x, z, pad, out);
    this.funicular.collect(x, z, pad, out);
    this.streamer.getStreamedColliders(x, z, out, pad);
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
    this.hemiLight = new THREE.HemisphereLight(0xadcfff, 0x655343, 0.85);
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
  }

  private buildTerrain(initX: number, initZ: number): void {
    // Chunked LOD terrain & on-demand outer lake-basin streaming (800 m tiles)
    this.streamer = new WorldStreamer(createTerrainMaterial(), this.scheduler, initX, initZ);
    this.streamer.refineSunCulling(this.sunLight);
    this.streamer.refineSunCulling(this.farShadowLight);
    this.group.add(this.streamer.group);
    this.scene.onBeforeRender = (_, scene, camera) => this.streamer.cullBatches(camera, scene.fog);
    this.scene.onAfterRender = () => this.streamer.restoreBatches();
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
    dustWithSnow(woodMat);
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
    // Speed bumps of streamed chunks join this list while their chunk is loaded
    bindSpeedBumps(this.speedBumps);
    const { group, colliders, speedBumps } = buildRoadNetwork();
    this.group.add(group);
    this.streamer.registerStaticBatches(group);
    this.colliders.push(...colliders);
    this.speedBumps.push(...speedBumps);
    // The streamed basin's road network (its junctions) is laid out once, here during loading,
    // instead of inside the first chunk that streams in; its splitter islands keep trees and
    // posts off them wherever the chunk is that draws them
    const net = basinRoadNetwork();
    for (const isl of roadIslands(net.layout, net.roads)) registerJunctionLayout(isl.outline);
  }

  /** Line 139 across the whole map, streamed per 800 m cell like the chunks (RailroadBuilder.ts). */
  private buildRailroad(): void {
    this.rail = new RailTrackStreamer(this.scheduler);
    this.group.add(this.rail.group);
    // Plan the cells around where the streamer was told the mover is (spawn or resumed spot)
    this.rail.update(this.scheduler.moverX, this.scheduler.moverZ);
  }

  private buildBuildings(): void {
    const buildingsResult = buildZarzeczeBuildings(OSM_BUILDINGS.filter((b) => !isTavernBuilding(b)), ROADS, LANDMARKS);
    this.group.add(buildingsResult.group);
    this.streamer.registerStaticBatches(buildingsResult.group);
    this.colliders.push(...buildingsResult.colliders);
    this.windowMaterials.push(...buildingsResult.windowMaterials);
  }

  /**
   * Pavements, street lamps, crossings, bus stops, town signs, delineators and guardrails of the
   * core, by the same rules as every streamed chunk (StreetFurniture.ts). After the houses (it
   * keeps clear of them), before the trees and street name posts (they keep clear of it).
   */
  private buildStreetFurniture(): void {
    const core = buildCoreFurniture(this.colliders.slice(), ZARZECZE_CENTRUM_SHELTER);
    this.group.add(core.group);
    this.streamer.registerStaticBatches(core.group);
    this.colliders.push(...core.colliders);
    this.group.add(furnitureStandIns());
    this.group.add(islandStandIns());
    this.streetLampBulbMats.push(...furnitureGlowMaterials());
    for (let i = 0; i < LAMP_LIGHTS; i++) {
      const pl = new THREE.PointLight(LAMP_LIGHT.color, 0, LAMP_LIGHT.distance, LAMP_LIGHT.decay);
      this.group.add(pl);
      this.streetPointLights.push(pl);
    }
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
      if (isNearTavern(x, z, 0.8)) continue;
      if (isInSchoolGround(x, z, 1)) continue;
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
        height,
      });
      const base = getTerrainHeight(x, z);
      trees.push({ x, y: base, z, species, h: height, crown });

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
        registerCrown(box, crown, height, base);
        this.colliders.push(box);
        indexCollider(box);
      }
    }

    // Unified TreeLod (same near/far dithered LOD and 200 m / 400 m cells as ForestStreamer)
    this.coreTrees = buildTreeLodSet(trees, 'trees-core', 'trees-core');
    this.group.add(this.coreTrees.group);
  }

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
      isInSchoolGround(x, z, 1) ||
      solids.some((c) => x > c.minX - 0.6 && x < c.maxX + 0.6 && z > c.minZ - 0.6 && z < c.maxZ + 0.6)
    );
    const built = buildStreetSigns(spots);
    if (!built) return;
    this.group.add(built.mesh);
    this.colliders.push(...built.colliders);
    this.streetSigns = built.info;
    built.goLive('core');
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
    const view = Number.isFinite(this.viewPos.x) ? this.viewPos : carPos;
    this.forest?.update(carPos.x, carPos.z, view.x, view.z);
    if (this.coreTrees && !(Math.hypot(view.x - this.lastCoreTreeCamX, view.z - this.lastCoreTreeCamZ) < 15)) {
      this.lastCoreTreeCamX = view.x;
      this.lastCoreTreeCamZ = view.z;
      updateTreeLodVisibility(this.coreTrees, view.x, view.z);
    }
    this.rail?.update(carPos.x, carPos.z);
    const revision = this.streamer.colliderRevision + this.forest.colliderRevision;
    this.groundShade.update(carPos.x, carPos.z, revision, this.scheduler,
      () => this.getActiveColliders(carPos.x, carPos.z));
    this.riversAndBridges.update(elapsedTime);

    // 1. Animate Jezioro Żywieckie ripples (vertex shader; game clock so it stays in
    // lockstep with the CPU lakeWaveAt the boats and swimmers stand on)
    if (this.lakeWaveUniform) this.lakeWaveUniform.value = elapsedTime;

    // The match on the Tawerna's terrace
    this.terrace?.screen.update(
      Math.min(0.1, Math.max(0, elapsedTime - this.terraceClock)),
      view,
      timeOfDayHours >= TERRACE_HOURS[0] && timeOfDayHours < TERRACE_HOURS[1]
    );
    this.summits?.update(carPos.x, carPos.z, view.x, view.z);
    this.funicular?.update(Math.min(0.1, Math.max(0, elapsedTime - this.terraceClock)), timeOfDayHours, view.x, view.z);
    this.terraceClock = elapsedTime;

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

    this.shadowDir.set(sunX * sunDist, Math.max(25, sunY * sunDist), sunDist * sunSouth(sunY)).normalize();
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

    // 4. Day / Dusk / Night sky & lighting palette (module-level palette constants + one
    // scratch color: this runs every frame and must not allocate)
    const dayFactor = THREE.MathUtils.clamp((sunY + 0.12) / 0.55, 0, 1);
    const sunsetFactor = THREE.MathUtils.clamp(1 - Math.abs(sunY - 0.12) / 0.28, 0, 1);

    const skyColor = this.skyColorScratch
      .copy(ZarzeczeWorld.SKY_NIGHT)
      .lerp(ZarzeczeWorld.SKY_DAY, dayFactor)
      .lerp(ZarzeczeWorld.SKY_SUNSET, sunsetFactor * 0.86);
    this.scene.background = skyColor;
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.copy(skyColor);
    }

    // 5. Distant relief: Skrzyczne beacon, Góra Żar lights
    this.skyline.update(elapsedTime, dayFactor, skyColor, carPos);

    // Longer path through the atmosphere in late afternoon. Warm the direct
    // beam gradually, keeping the open sky cool on shaded facades.
    const lowSun = 1 - THREE.MathUtils.smoothstep(sunY, 0.22, 1.08);
    const twilight = 1 - THREE.MathUtils.smoothstep(Math.abs(sunY), 0.02, 0.36);
    const totalSunIntensity = 0.2 + dayFactor * (3.85 - 0.58 * lowSun);
    this.sunLight.color.copy(ZarzeczeWorld.SUN_DAY)
      .lerp(ZarzeczeWorld.SUN_LOW, lowSun * dayFactor)
      .lerp(ZarzeczeWorld.SUN_SUNSET, sunsetFactor);
    this.sunLight.intensity = totalSunIntensity * 0.74;
    this.farShadowLight.color.copy(this.sunLight.color);
    this.farShadowLight.intensity = totalSunIntensity * 0.26;

    this.hemiLight.color.copy(ZarzeczeWorld.SKY_FILL).lerp(ZarzeczeWorld.BLUE_HOUR, twilight);
    this.hemiLight.groundColor.copy(ZarzeczeWorld.GROUND_NIGHT).lerp(ZarzeczeWorld.GROUND_DAY, dayFactor);
    this.hemiLight.intensity = 0.25 + dayFactor * 0.66 + twilight * 0.35;
    this.ambientLight.intensity = 0.14 - dayFactor * 0.04;

    // Night illumination for house windows & streetlamps (pushes above selective bloom threshold)
    const nightGlow = 1 - dayFactor;
    for (const wm of this.windowMaterials) {
      wm.emissiveIntensity = 0.04 + nightGlow * 1.55;
    }
    // Red aviation lights on the mast of Żar: a slow blink after dark
    summitMaterials().beacon.emissiveIntensity = nightGlow * (1.2 + 1.8 * Math.max(0, Math.sin(elapsedTime * 2.2)));
    for (const bm of this.streetLampBulbMats) {
      bm.emissiveIntensity = 0.1 + nightGlow * 3.4;
    }
    // By day the lamp lights stay in the scene at intensity 0: the shader steps over them, and
    // hiding them would change every lit program at dusk (idleLights.ts)
    if (nightGlow > 0.001) this.placeLampLights(carPos, nightGlow * 32);
    else for (const pl of this.streetPointLights) pl.intensity = 0;
  }

  /**
   * Puts the pooled lamp lights on the lamps nearest the player, wherever on the map. A light is
   * faded out before the lamp it sits on drops out of the nearest few, so a hand-over never shows.
   * Spare lights stay visible at intensity 0 (the light count, and so the shaders, never change).
   */
  private placeLampLights(carPos: THREE.Vector3, intensity: number): void {
    if (this.floodlights) {
      this.streetPointLights.forEach((pl, i) => {
        const spot = this.floodlights![i];
        if (spot) pl.position.copy(spot);
        pl.intensity = spot ? intensity * FLOODLIGHT_GAIN : 0;
      });
      return;
    }
    const near = getLampSpotsNear(carPos.x, carPos.z, LAMP_LIGHT_REACH + 30, this.lampNear);
    const dist = this.lampDist;
    const order = this.lampOrder;
    dist.length = near.length;
    order.length = near.length;
    for (let i = 0; i < near.length; i++) {
      dist[i] = near[i].distanceTo(carPos);
      order[i] = i;
    }
    order.sort((a, b) => dist[a] - dist[b]);
    const n = this.streetPointLights.length;
    // Fade out by the distance of the first lamp that gets no light
    const cut = Math.min(LAMP_LIGHT_REACH, near.length > n ? dist[order[n]] : LAMP_LIGHT_REACH);
    for (let i = 0; i < n; i++) {
      const pl = this.streetPointLights[i];
      if (i >= near.length) {
        pl.intensity = 0;
        continue;
      }
      const spot = near[order[i]];
      pl.position.copy(spot);
      pl.intensity = intensity * (1 - THREE.MathUtils.smoothstep(dist[order[i]], cut * 0.7, cut));
    }
  }

  private floodlights: THREE.Vector3[] | null = null;

  /**
   * An arcade match: after dark the pooled lamp lights shine from the pitch's four masts instead
   * of the street's lamps (the same number of lights, so no shader changes), and the ball lying
   * on the centre spot is put away.
   */
  public setMatch(on: boolean): void {
    const fp = FOOTBALL_PITCH;
    this.floodlights = on
      ? [[-1, -1], [1, 1], [1, -1], [-1, 1]].map(([sx, sz]) => {
          const [x, z] = fp.toWorld(sx * (fp.halfL - 2.5), sz * (fp.halfW - 2.5));
          return new THREE.Vector3(x, fp.padY + 14, z);
        })
      : null;
    const l = on ? FLOODLIGHT : LAMP_LIGHT;
    for (const pl of this.streetPointLights) {
      pl.color.setHex(l.color);
      pl.distance = l.distance;
      pl.decay = l.decay;
    }
    const ball = this.group.getObjectByName('pitch-ball');
    if (ball) ball.visible = !on;
  }

  /** Parts the debug feature switches reach into (src/debug/gameFeatures.ts). */
  public debugParts() {
    return {
      streamer: this.streamer,
      scheduler: this.scheduler,
      defaultBudgetMs: QUALITY.streamBudgetMs,
      trails: this.trails,
      forest: this.forest,
      skyline: this.skyline,
      sunLight: this.sunLight,
      farShadowLight: this.farShadowLight,
      streetPointLights: this.streetPointLights,
    };
  }

  public applyWeatherFog(fogCover: number, fogColor: THREE.Color): void {
    this.skyline.setWeatherFog(fogCover, fogColor);
  }
}
