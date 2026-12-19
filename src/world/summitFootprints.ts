/**
 * Where the hand-measured scenery of Góra Żar (ZarScenery.ts) and Przełęcz Kocierska
 * (KocierzScenery.ts) stands, for the systems that would otherwise put something there:
 *  - replacesFootprint(): buildings of the map data drawn by those modules instead of the house kit,
 *  - isOnSummitScenery(): ground to keep clear of trees, bushes and grass.
 *
 * Outlines from OpenStreetMap (ways named at each), checked against the GUGiK orthophoto; world
 * metres. No imports: anything may read this.
 */
export type Pt = [number, number];

/** Kolej linowo-terenowa na Żar (OSM way 30663493), lower to upper station: the line's east track. */
export const FUNICULAR_LINE: ReadonlyArray<Pt> = [
  [3352.3, -6239.7], [3353.2, -6245.8], [3390.6, -6438.1], [3421.4, -6599.8], [3447.3, -6739.0], [3464.2, -6825.9],
  [3470.5, -6851.4], [3475.1, -6875.0], [3478.4, -6894.2], [3480.5, -6912.3], [3506.7, -7051.3], [3520.4, -7117.4],
  [3555.5, -7308.7], [3577.0, -7418.0], [3580.8, -7438.9], [3586.1, -7478.9], [3590.2, -7501.5], [3594.6, -7524.5],
];
/** The passing loop's west track (OSM way 99192083), lower to upper end. */
export const FUNICULAR_LOOP: ReadonlyArray<Pt> = [
  [3464.2, -6825.9], [3467.2, -6851.7], [3471.8, -6875.7], [3475.7, -6894.3], [3480.5, -6912.3],
];

// --- Góra Żar: buildings ----------------------------------------------------------------------
/** Upper station with its restaurant (OSM way 168649212). */
export const UPPER_STATION: Pt[] = [
  [3586.4, -7502.2], [3595.6, -7500.4], [3601.9, -7532.5], [3589.9, -7534.8], [3590.5, -7537.8], [3573.6, -7541.1],
  [3571.3, -7529.5], [3587.5, -7526.3],
];
/** The "Meteo" house with its round tower (OSM way 397530078). */
export const METEO_HOUSE: Pt[] = [
  [3539.3, -7559.8], [3537.3, -7570.1], [3544.9, -7571.7], [3547, -7574], [3549.2, -7572.4], [3550, -7567.4], [3548, -7566.5], [3548.9, -7561.8],
];
/** Intake / outlet block on the reservoir's south-west corner (OSM way 264474745). */
export const INTAKE_BLOCK: Pt[] = [[3633.4, -7482.9], [3646.7, -7488.6], [3633.7, -7518.9], [3620.5, -7513.3]];
/** The round pavilion with a white dome, and the small round one by it (OSM ways 402958173, -71, -74). */
export const DOME: Pt[] = [[3499, -7563.9], [3513.3, -7563.9], [3513.3, -7575], [3499, -7575]];
/** Lower station (not in OSM as a building; outline off the orthophoto). */
export const LOWER_STATION: Pt[] = [
  [3341.2, -6223.8], [3342.4, -6239.2], [3346.6, -6239.4], [3349.6, -6256.2], [3358.8, -6254.6], [3357.4, -6240.6], [3370, -6235.2], [3367.6, -6219.6],
];

// --- Przełęcz Kocierska -----------------------------------------------------------------------
/** The hotel above the pass (OSM way 388612416). */
export const KOCIERZ_HOTEL: Pt[] = [
  [10176.4, -6625.4], [10165.8, -6618.4], [10182, -6593.8], [10177.8, -6591.2], [10179.2, -6589], [10167.2, -6581.3],
  [10149.4, -6608.8], [10143, -6604.7], [10134.7, -6617.8], [10128.5, -6613.9], [10136.2, -6600.3], [10138.1, -6596.1],
  [10145.4, -6600.9], [10169.1, -6564.2], [10175.3, -6568.3], [10173.9, -6570.5], [10190.6, -6581.4], [10193.1, -6576.4],
  [10189.2, -6574.1], [10193.5, -6567.5], [10197.3, -6570], [10209.1, -6551.2], [10220.6, -6558.3],
];

/** Open ground kept free of trees: the squares, car parks, pools and pitches (OSM and orthophoto). */
export const KOCIERZ_PASS_PARKING: Pt[] = [
  [10744.2, -6296.1], [10757.5, -6317.7], [10731.1, -6329.7], [10706.7, -6345.9], [10694.9, -6330.3], [10732.4, -6304.3],
];
export const KOCIERZ_GATE_PARKING: Pt[] = [
  [10379.7, -6498.7], [10412.6, -6493.2], [10436, -6486.1], [10432.5, -6458.5], [10423.8, -6457], [10413.6, -6458.4], [10407.3, -6464.1], [10397.1, -6472.7],
];
export const KOCIERZ_HOTEL_PARKING: Pt[] = [
  [10356.9, -6507], [10357.3, -6511.3], [10344, -6516.1], [10321.3, -6520.1], [10316.4, -6522.2], [10294.6, -6570.3], [10282.8, -6583.2],
  [10267.4, -6596.8], [10260.3, -6603.2], [10250.8, -6607.2], [10240.7, -6599.5], [10256.9, -6580], [10274.5, -6555.2], [10273.6, -6546.8],
  [10278.5, -6534.4], [10287.6, -6524.8], [10315.5, -6515.9], [10318, -6513.1],
];
export const KOCIERZ_COURT_PARKING: Pt[] = [
  [10255.5, -6518.3], [10255.5, -6531.3], [10252.7, -6540.9], [10240.5, -6564.1], [10221.1, -6552.1], [10233.8, -6530.6], [10234.9, -6523.4], [10235.6, -6518.4],
];
/** The hotel's forecourt with its round bed (orthophoto). */
export const KOCIERZ_FORECOURT: Pt[] = [
  [10175, -6563], [10191, -6574], [10207, -6549], [10202, -6526], [10183, -6522], [10168, -6531], [10164, -6553],
];
/** Sun deck round the open-air pool (orthophoto). */
export const KOCIERZ_POOL_DECK: Pt[] = [
  [10299, -6591], [10318, -6605], [10353, -6591], [10355, -6549], [10340, -6541], [10330, -6546], [10312, -6569],
];
export const KOCIERZ_TENNIS: Pt[] = [[10375.5, -6591], [10412.5, -6588], [10409.8, -6557], [10374, -6560]];

/** The gravel square on top of Żar between the stations, the mast and the crest gate (orthophoto). */
export const ZAR_PLAZA: Pt[] = [
  [3554, -7553], [3561, -7556.5], [3572, -7551], [3573, -7542], [3591, -7538.5], [3591, -7536], [3602.5, -7533.5], [3600, -7502],
  [3606, -7500], [3608.5, -7512], [3613, -7540], [3613.4, -7571], [3604, -7572], [3590, -7570.5], [3572, -7571], [3560, -7571], [3553, -7561],
];
/** Restaurant terrace (orthophoto). */
export const ZAR_TERRACE: Pt[] = [[3555, -7528.6], [3557.6, -7549.6], [3571.6, -7546.6], [3573.6, -7541.1], [3571.3, -7529.5], [3587.3, -7525.8], [3586, -7515.6]];

/** Main walls of Schronisko PTTK Skrzyczne, OSM way 299476702, without its canopies. */
export const SKRZYCZNE_HUT: Pt[] = [[-10318, 3861.1], [-10314.6, 3878.5], [-10297, 3875], [-10300.4, 3857.6]];

const REPLACED: Pt[][] = [SKRZYCZNE_HUT, UPPER_STATION, METEO_HOUSE, INTAKE_BLOCK, DOME, LOWER_STATION, KOCIERZ_HOTEL];
const CLEAR: Array<{ poly: Pt[]; pad: number }> = [
  ...REPLACED.map((poly) => ({ poly, pad: 3 })),
  // The mast's fenced yard at the pass (OSM way 620267295)
  { poly: [[10802.9, -6322.4], [10817.1, -6317.3], [10813.4, -6306.9], [10799.2, -6311.9]], pad: 2 },
  // Round end of the hotel's long wing, past its OSM outline (orthophoto, LiDAR)
  { poly: [[10163, -6626], [10168.9, -6632], [10174.8, -6626], [10168.9, -6620]], pad: 1.5 },
  ...[KOCIERZ_PASS_PARKING, KOCIERZ_GATE_PARKING, KOCIERZ_HOTEL_PARKING, KOCIERZ_COURT_PARKING, KOCIERZ_FORECOURT, KOCIERZ_POOL_DECK, KOCIERZ_TENNIS, ZAR_PLAZA, ZAR_TERRACE].map(
    (poly) => ({ poly, pad: 1.2 })
  ),
];
/** Half width of the funicular's fenced strip (fences OSM ways 168649218 and 168649219). */
export const FUNICULAR_STRIP_HALF = 4.4;

function inside(poly: ReadonlyArray<Pt>, x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, az] = poly[i];
    const [bx, bz] = poly[j];
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) c = !c;
  }
  return c;
}

function distToLine(line: ReadonlyArray<Pt>, x: number, z: number, closed: boolean): number {
  let best = Infinity;
  const n = closed ? line.length : line.length - 1;
  for (let i = 0; i < n; i++) {
    const [ax, az] = line[i];
    const [bx, bz] = line[(i + 1) % line.length];
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz));
  }
  return best;
}

const box = (polys: ReadonlyArray<ReadonlyArray<Pt>>, pad: number) => {
  const b = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
  for (const p of polys) {
    for (const [x, z] of p) {
      b.x0 = Math.min(b.x0, x - pad);
      b.x1 = Math.max(b.x1, x + pad);
      b.z0 = Math.min(b.z0, z - pad);
      b.z1 = Math.max(b.z1, z + pad);
    }
  }
  return b;
};
const within = (b: ReturnType<typeof box>, x: number, z: number): boolean => x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1;
const CLEAR_BOXES = CLEAR.map((c) => box([c.poly], c.pad));
const LINE_BOX = box([FUNICULAR_LINE, FUNICULAR_LOOP], 12);

/** A building of the map data centred at (x, z) that the summit scenery draws itself. */
export function replacesFootprint(x: number, z: number): boolean {
  return REPLACED.some((p, i) => within(CLEAR_BOXES[i], x, z) && inHull(p, x, z));
}

/** Inside the convex hull of `p` (the centre of an L-shaped house lies outside its own outline). */
function inHull(p: ReadonlyArray<Pt>, x: number, z: number): boolean {
  for (let i = 0; i < p.length; i++) {
    for (let j = i + 1; j < p.length; j++) {
      for (let k = j + 1; k < p.length; k++) if (inside([p[i], p[j], p[k]], x, z)) return true;
    }
  }
  return false;
}

export const SKRZYCZNE_MAST = { x: -10472.4, z: 3787.4, height: 87 };

/** Ground the summit scenery covers (plus `pad` m): no tree, bush or grass grows there. */
export function isOnSummitScenery(x: number, z: number, pad = 0): boolean {
  if (Math.abs(x - SKRZYCZNE_MAST.x) < 5 + pad && Math.abs(z - SKRZYCZNE_MAST.z) < 5 + pad) return true;
  if (within(LINE_BOX, x, z)) {
    const r = FUNICULAR_STRIP_HALF + pad;
    if (distToLine(FUNICULAR_LINE, x, z, false) < r || distToLine(FUNICULAR_LOOP, x, z, false) < r) return true;
  }
  for (let i = 0; i < CLEAR.length; i++) {
    const c = CLEAR[i];
    const b = CLEAR_BOXES[i];
    if (x < b.x0 - pad || x > b.x1 + pad || z < b.z0 - pad || z > b.z1 + pad) continue;
    if (inside(c.poly, x, z) || distToLine(c.poly, x, z, true) < c.pad + pad) return true;
  }
  return false;
}
