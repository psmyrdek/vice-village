import * as THREE from 'three';
import { FACADE_PARS, proceduralize } from './ProceduralSurfaces';

/**
 * Elevations of the non-house building types (BuildingBuilder.ts archetypes): a blok of flats,
 * a school or public building, an industrial or retail hall, a garage row and a church. Like the
 * house facades they are drawn per pixel from each wall's real size (vProcI = the instance's
 * scale), so an 80 m blok gets 26 window bays and five stairwells instead of stretched ones,
 * and windows light up at night through the same emissive path as the houses.
 */
export type ArchetypeFacadeKind = 'blok' | 'public' | 'hall' | 'retail' | 'garage' | 'church';

/** sRGB hex -> linear GLSL vec3 literal. */
function C(hex: string): string {
  const c = new THREE.Color(hex);
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
}

const ARCH_PARS = /* glsl */ `
/** Round-headed opening of half-size b (semicircle of radius b.x on top). */
float sdArch(vec2 p, vec2 b) {
  float r = b.x;
  float dBox = pBox(p - vec2(0.0, -r * 0.5), vec2(b.x, b.y - r * 0.5));
  float dC = length(p - vec2(0.0, b.y - r)) - r;
  return min(dBox, dC);
}

/** Leaded stained glass inside the shape of signed distance d (lit from inside at night). */
void pStained(vec2 p, float d, float aa, float rnd, inout vec3 col, inout float rough, inout vec3 emis) {
  float m = pFill(d, aa);
  if (m <= 0.0) return;
  vec3 vc = pVoronoi(p * 2.4 + rnd * 17.0);
  vec3 g = mix(${C('#23407a')}, ${C('#8c2a2a')}, step(0.45, vc.z));
  g = mix(g, ${C('#c79a2e')}, step(0.78, vc.z));
  g = mix(g, ${C('#2f6b45')}, step(0.92, vc.z));
  float lead = 1.0 - smoothstep(0.02, 0.05, vc.y);
  g *= 1.0 - 0.75 * lead;
  float frame = pBand(d, -0.09, 0.0, aa);
  col = mix(col, mix(g, ${C('#5d5a55')}, frame), m);
  rough = mix(rough, 0.25, m);
  emis += (g * 1.4 + 0.2) * (1.0 - lead) * (1.0 - frame) * m;
}
`;

const ARCH_BODY = /* glsl */ `
vec3 S = vProcI.xyz;
float seed = vProcI.w;
vec3 an = abs(vProcN);
float W;
float u;
float faceId;
if (an.x > 0.5) {
  W = S.z;
  u = -vProcL.z * sign(vProcN.x);
  faceId = vProcN.x > 0.0 ? 1.0 : 3.0;
} else {
  W = S.x;
  u = vProcL.x * sign(vProcN.z);
  faceId = vProcN.z > 0.0 ? 0.0 : 2.0;
}
u += W * 0.5;
float H = S.y;
float v = vProcL.y + H * 0.5;
vec2 uv2 = vec2(u, v);
float fp = pFoot(uv2);
float aa = fp * 0.7;
float bSeed = pHash(vec2(seed * 517.0, 3.3));
float bSeed2 = pHash(vec2(seed * 271.0, 8.1));
float otherW = an.x > 0.5 ? S.x : S.z;
// Short (end) walls; the long walls are the front (+Z, faceId 0) and the back
bool isSide = W < otherW - 0.5 || (abs(W - otherW) <= 0.5 && (faceId == 1.0 || faceId == 3.0));

vec3 col;
float rough;
float h = 0.0;
vec3 emis = vec3(0.0);

// ---- wall finish ----------------------------------------------------------------
#if KIND == 3
  // Profiled steel cladding: vertical ribs every 30 cm
  float rib = abs(fract(u / 0.3) - 0.5) * 2.0;
  float fR = pFade(fp, 0.3);
  col = uWall * (0.9 + 0.14 * bSeed);
  col *= mix(1.0, 0.84 + 0.2 * smoothstep(0.2, 0.8, rib), fR);
  col *= 0.95 + 0.08 * pNoise(uv2 * vec2(0.4, 2.0) + seed * 13.0);
  h += smoothstep(0.3, 0.7, rib) * 0.01 * fR;
  rough = 0.55;
  float plinthH = 0.8;
  float topBand = 0.45;
#else
  // Rendered masonry: per-building shade, trowel blotches, fine stucco grain
  col = uWall * (0.9 + 0.2 * bSeed);
  col = mix(col, col * vec3(1.05, 1.0, 0.9), bSeed2 * 0.5);
  col *= 0.93 + 0.14 * pFbm(uv2 * 0.5 + seed * 30.0 + faceId * 7.0);
  col *= 1.0 + (pNoise(uv2 * 170.0) - 0.5) * 0.12 * pFade(fp, 0.012);
  h += (pNoise(uv2 * 90.0) - 0.5) * 0.0015 * pFade(fp, 0.02);
  rough = 0.9;
  #if KIND == 4
    float plinthH = 0.2;
    float topBand = 0.22;
  #elif KIND == 5
    float plinthH = 0.9;
    float topBand = 0.4;
  #else
    float plinthH = 0.6;
    float topBand = 0.55;
  #endif
#endif

// Weathering: soot under the eaves, splash-back above the plinth, run-off streaks
col *= 1.0 - 0.14 * smoothstep(0.5, 0.0, H - topBand - v);
col *= 1.0 - 0.16 * smoothstep(0.6, 0.0, v - plinthH);
col *= 1.0 - 0.06 * smoothstep(0.5, 0.9, pFbm(vec2(u * 3.1 + seed * 50.0, v * 0.3))) * smoothstep(plinthH, H, v);
col *= 0.9 + 0.1 * smoothstep(0.0, 0.3, min(u, W - u));

// Attic / coping band under the roof edge
col = mix(col, ${C('#77746e')} * (0.85 + 0.3 * pNoise(uv2 * vec2(3.0, 40.0))), step(H - topBand, v) * 0.7);

// ---- plinth (below every opening) --------------------------------------------------
float inPlinth = pFill(v - plinthH, aa);
if (inPlinth > 0.0) {
  #if KIND == 5
    float ch = 0.3;
    float course = floor(v / ch);
    float sx = u / (ch * 2.3) + 0.5 * mod(course, 2.0);
    float sr = pHash(vec2(floor(sx), course) + seed * 57.0);
    vec3 stone = mix(${C('#6f6b64')}, ${C('#9a948a')}, sr) * (0.85 + 0.3 * pNoise(uv2 * 20.0));
    float jd = min((0.5 - abs(fract(sx) - 0.5)) * ch * 2.3, (0.5 - abs(fract(v / ch) - 0.5)) * ch);
    stone = mix(stone, ${C('#45433f')}, (1.0 - smoothstep(0.006, 0.014 + fp, jd)) * pFade(fp, ch));
  #else
    vec3 stone = ${C('#7d7a74')} * (0.82 + 0.3 * pNoise(uv2 * vec2(6.0, 10.0) + seed * 9.0));
  #endif
  stone = mix(stone, ${C('#3f4a33')}, smoothstep(0.25, 0.0, v) * 0.35);
  col = mix(col, stone, inPlinth);
  rough = mix(rough, 1.0, inPlinth);
}
col *= 1.0 - 0.2 * pBand(v, plinthH, plinthH + 0.05, aa + 0.01);

// ---- bays from the wall's real length ------------------------------------------------
float bodyH = max(0.5, H - plinthH - topBand);
float cornerM = clamp(W * 0.06, 0.6, 1.4);
float innerW = max(0.2, W - 2.0 * cornerM);
float uIn = u - cornerM;
bool inMargin = uIn < 0.0 || uIn > innerW;
float nB = max(1.0, floor(innerW / BAY_W + 0.45));
float bw = innerW / nB;
float bay = clamp(floor(uIn / bw), 0.0, nB - 1.0);
float ub = uIn - (bay + 0.5) * bw;

#if KIND <= 2
  // ---- blok of flats / school or public building: storeys, stairwells, balconies ----
  float nFl = clamp(floor((bodyH + 0.3) / FLOOR_H), 1.0, 20.0);
  float flH = bodyH / nFl;
  float fl = clamp(floor((v - plinthH) / flH), 0.0, nFl - 1.0);
  float vf = v - plinthH - fl * flH;
  vec2 wid = vec2(bay + faceId * 13.0, fl + seed * 191.0);
  float wr = pHash(wid);
  float wr2 = pHash(wid + 41.7);

  // One entrance per stairwell (klatka) on the front: blok every DOOR_EVERY bays, public in the middle
  float dMid = floor(min(DOOR_EVERY, nB) * 0.5);
  bool stairCol = !inMargin && faceId < 0.5 && abs(mod(bay, DOOR_EVERY) - dMid) < 0.5;
  bool isDoor = stairCol && fl < 0.5;
  bool stair = stairCol && fl > 0.5;
  float sideStyle = pHash(vec2(seed * 71.0, faceId * 17.0));
  bool sideBlank = isSide && (W < 6.0 || (W < 13.0 && sideStyle < SIDE_BLANK));
  bool hasWin = !inMargin && !isDoor && !sideBlank;
  vec2 wb = vec2(min(WIN_HW, bw * 0.5 - 0.3), min(WIN_HH, flH * 0.5 - 0.45));
  vec2 wp = vec2(ub, vf - (flH * 0.5 + 0.1));

  #if BALCONY == 1
    // Balconies stacked in whole columns on the long walls (never on the stairwell column)
    float colR = pHash(vec2(bay + faceId * 13.0, seed * 31.0));
    bool balcCol = !isSide && !inMargin && !stairCol && colR > 0.42;
    bool balc = balcCol && fl > 0.5;
    // Panel joints and the coloured bands of a thermo-modernised blok
    float band = step(0.7, pHash(vec2(floor(bay / 2.0) + faceId * 7.0, seed * 13.0)));
    if (!inMargin && !isSide) col = mix(col, uAccent * (0.9 + 0.15 * bSeed), band * 0.85);
    float seamH = pLine(abs(vf), 0.012, fp) * step(0.5, fl);
    float seamV = inMargin ? 0.0 : pLine(abs(abs(ub) - bw * 0.5), 0.012, fp);
    col *= 1.0 - 0.18 * max(seamH, seamV) * pFade(fp, 0.05);
    // Shade under the slab of the balcony above
    if (balcCol && fl < nFl - 0.5) {
      col *= 1.0 - 0.3 * smoothstep(0.6, 0.0, flH - vf) * pBand(ub, -bw * 0.5 + 0.1, bw * 0.5 - 0.1, aa);
    }
  #else
    bool balc = false;
    // String course between storeys
    col *= 1.0 - 0.15 * pLine(abs(vf), 0.03, fp) * step(0.5, fl);
  #endif

  if (stair) {
    // Stairwell: a narrow tall light, half a storey down (the landings)
    vec2 sp = vec2(ub, vf - flH * 0.5 + 0.1);
    vec2 sb = vec2(min(0.38, bw * 0.5 - 0.3), flH * 0.5 - 0.4);
    col *= 1.0 - 0.4 * pFill(pBox(sp, sb + 0.03), aa + 0.01);
    pWindow(sp, sb, 1.0, aa, wr, wr2, WIN_FRAME, col, rough, emis);
  } else if (balc) {
    // Balcony door and window behind a railing panel on a concrete slab
    vec2 dp = vec2(ub, vf - (flH * 0.5 - 0.05));
    vec2 db = vec2(min(wb.x + 0.35, bw * 0.5 - 0.35), flH * 0.5 - 0.35);
    col *= 1.0 - 0.45 * pFill(pBox(dp, db + 0.03), aa + 0.01);
    pWindow(dp, db, 3.0, aa, wr, wr2, WIN_FRAME, col, rough, emis);
    float rw = bw * 0.5 - 0.12;
    float rail = pFill(pBox(vec2(ub, vf - 0.55), vec2(rw, 0.55)), aa);
    float slab = pFill(pBox(vec2(ub, vf + 0.04), vec2(rw + 0.05, 0.1)), aa);
    vec3 railCol = bSeed2 > 0.5 ? mix(uAccent, vec3(0.92), 0.35) : uTrim * 0.92;
    railCol *= 0.92 + 0.08 * pNoise(vec2(ub * 3.0, vf * 3.0) + wr * 9.0);
    railCol *= 1.0 - 0.25 * pBand(vf, 1.0, 1.1, aa);
    col = mix(col, railCol, rail);
    col = mix(col, uTrim * 0.75, slab);
    emis *= 1.0 - max(rail, slab);
    rough = mix(rough, 0.8, rail);
    h += rail * 0.02;
  } else if (hasWin) {
    col *= 1.0 - 0.45 * pFill(pBox(wp - vec2(0.015, -0.02), wb + 0.02), aa + 0.01);
    pWindow(wp, wb, PANES, aa, wr, wr2, WIN_FRAME, col, rough, emis);
    vec2 sp2 = vec2(wp.x, wp.y + wb.y + 0.04);
    col = mix(col, ${C('#cfcbc2')}, pFill(pBox(sp2, vec2(wb.x + 0.08, 0.035)), aa));
  } else if (isDoor) {
    // Entrance: glazed double door under a canopy
    vec2 dhs = vec2(min(0.9, bw * 0.5 - 0.3), min(1.15, flH * 0.5 - 0.05));
    vec2 dp = vec2(ub, vf - dhs.y);
    col = mix(col, uTrim * 0.6, pFill(pBox(dp, dhs + 0.1), aa) * step(0.0, vf));
    pWindow(dp, dhs - 0.06, 2.0, aa, wr, 0.9, ${C('#3a3f45')}, col, rough, emis);
    float can = pBand(vf, dhs.y * 2.0 + 0.05, dhs.y * 2.0 + 0.25, aa) * pBand(ub, -dhs.x - 0.5, dhs.x + 0.5, aa);
    col = mix(col, uTrim * 0.7, can);
    emis *= 1.0 - can;
  }
#elif KIND == 3
  // ---- industrial / retail hall ----------------------------------------------------
  float wr = pHash(vec2(bay + faceId * 13.0, seed * 191.0));
  float wr2 = pHash(vec2(bay + faceId * 13.0 + 41.7, seed * 191.0));
  bool front = faceId < 0.5;
  // A ribbon of high windows on the long walls
  #if RETAIL == 1
    bool ribbon = !isSide && !front && !inMargin && H > 5.0;
  #else
    bool ribbon = !isSide && !inMargin && H > 5.0;
  #endif
  if (ribbon) {
    float top = H - topBand - 0.45;
    pWindow(vec2(ub, v - (top - 0.55)), vec2(bw * 0.5 - 0.2, 0.55), 2.0, aa, wr, wr2, ${C('#9aa1a8')}, col, rough, emis);
  }
  #if RETAIL == 1
    // Glazed shopfront along the front, under a fascia in the shop's colour (lit at night)
    if (front && !inMargin && v < 3.6) {
      col *= 1.0 - 0.35 * pFill(pBox(vec2(ub, v - 1.85), vec2(bw * 0.5 - 0.05, 1.5)), aa + 0.01);
      pWindow(vec2(ub, v - 1.85), vec2(bw * 0.5 - 0.1, 1.45), 3.0, aa, wr, 0.95, ${C('#b8bec4')}, col, rough, emis);
    }
    float fas = front ? pBand(v, max(3.7, H - topBand - 1.3), H - topBand - 0.1, aa) : 0.0;
    col = mix(col, uAccent, fas);
    emis = mix(emis, uAccent * 0.9 + 0.1, fas);
  #else
    // Sectional doors on the front, every other bay
    if (front && !inMargin && mod(bay, 2.0) < 0.5) {
      vec2 dhs = vec2(min(2.2, bw * 0.5 - 0.5), min(2.3, (H - topBand) * 0.4));
      vec2 dp = vec2(ub, v - dhs.y);
      float dd = pBox(dp, dhs);
      float dm = pFill(dd, aa);
      vec3 dcol = mix(uAccent, vec3(0.72), 0.3);
      dcol *= 0.82 + 0.18 * smoothstep(0.0, 0.06, abs(fract(v / 0.5) - 0.5) * 0.5);
      col = mix(col, dcol, dm);
      rough = mix(rough, 0.5, dm);
      emis *= 1.0 - dm;
      col = mix(col, ${C('#33363a')}, pBand(dd, 0.0, 0.08, aa));
    }
  #endif
#elif KIND == 4
  // ---- garage / shed: an up-and-over door per bay on the front ------------------------
  if (faceId < 0.5 && !inMargin) {
    float wr = pHash(vec2(bay, seed * 191.0));
    vec2 dhs = vec2(min(1.25, bw * 0.5 - 0.2), min(1.05, (H - topBand) * 0.5 - 0.05));
    vec2 dp = vec2(ub, v - dhs.y - 0.02);
    float dd = pBox(dp, dhs);
    float dm = pFill(dd, aa);
    vec3 dcol = wr < 0.33 ? uAccent : (wr < 0.66 ? ${C('#7c7f84')} : ${C('#6b4a32')});
    dcol *= 0.85 + 0.15 * smoothstep(0.0, 0.06, abs(fract(dp.y / 0.42) - 0.5) * 0.42);
    col = mix(col, dcol, dm);
    rough = mix(rough, 0.55, dm);
    col *= 1.0 - 0.35 * pBand(dd, 0.0, 0.06, aa);
  }
#elif KIND == 5
  // ---- church: nave with tall stained-glass windows, portal and rose window; tower ----
  bool tower = H > 1.8 * max(W, otherW);
  if (tower) {
    // Belfry: louvred round-headed openings near the top, a clock face lower down
    vec2 bp = vec2(u - W * 0.5, v - (H - 3.0));
    float dA = sdArch(bp, vec2(min(0.7, W * 0.18), 1.5));
    vec3 lc = ${C('#2a2d31')} * (0.7 + 0.3 * smoothstep(0.0, 0.03, abs(fract(bp.y / 0.22) - 0.5) * 0.22));
    col = mix(col, lc, pFill(dA, aa));
    col *= 1.0 - 0.3 * pBand(dA, 0.0, 0.12, aa);
    float dO = length(vec2(u - W * 0.5, v - (H - 6.6))) - min(0.8, W * 0.18);
    col = mix(col, ${C('#f2efe6')}, pFill(dO, aa));
    col = mix(col, ${C('#2a2d31')}, pBand(dO, -0.09, 0.0, aa));
    float hands = pFill(pBox(vec2(u - W * 0.5, v - (H - 6.6) - 0.25), vec2(0.04, 0.3)), aa);
    col = mix(col, ${C('#2a2d31')}, hands * step(dO, 0.0));
    // Corner pilasters
    col *= 1.0 - 0.12 * (1.0 - pBand(u, 0.35, W - 0.35, aa));
  } else {
    bool portalFace = isSide && faceId == (bSeed > 0.5 ? 1.0 : 3.0);
    if (!isSide && !inMargin) {
      vec2 wb = vec2(min(0.75, bw * 0.5 - 0.5), min(2.6, bodyH * 0.34));
      vec2 wp = vec2(ub, v - (plinthH + bodyH * 0.52));
      float d = sdArch(wp, wb);
      col *= 1.0 - 0.3 * pBand(d, 0.0, 0.18, aa);
      pStained(wp, d, aa, pHash(vec2(bay + faceId * 13.0, seed)), col, rough, emis);
    } else if (portalFace) {
      // Portal: panelled timber door in a stone surround
      vec2 pb = vec2(min(1.3, W * 0.15), min(2.0, bodyH * 0.3));
      vec2 pp = vec2(u - W * 0.5, v - plinthH - pb.y + 0.6);
      float dP = sdArch(pp, pb);
      col = mix(col, ${C('#8d877c')}, pBand(dP, 0.0, 0.3, aa));
      vec3 wood = ${C('#4d2e18')} * (0.82 + 0.36 * pNoise(vec2(pp.x * 9.0, pp.y * 1.2 + seed * 9.0)));
      wood *= 1.0 - 0.35 * pLine(abs(pp.x), 0.02, fp);
      col = mix(col, wood, pFill(dP, aa));
      rough = mix(rough, 0.65, pFill(dP, aa));
      // Rose window above
      vec2 rp = vec2(u - W * 0.5, v - (plinthH + bodyH * 0.74));
      float rr = min(1.4, W * 0.12);
      float dR = length(rp) - rr;
      col *= 1.0 - 0.3 * pBand(dR, 0.0, 0.2, aa);
      pStained(rp, dR, aa, seed, col, rough, emis);
    }
  }
#endif

// Grounding shade where the wall meets the ground
col *= 0.75 + 0.25 * smoothstep(0.0, 0.35, v);

// Top and bottom faces are never seen as elevations
float isCap = step(0.5, an.y);
pCol = mix(col, uWall * 0.6, isCap);
pRough = mix(rough, 1.0, isCap);
pH = h * (1.0 - isCap);
pEmis = emis * (1.0 - isCap);
`;

const BASE_DEFINES: Record<string, string | number> = {
  FLOOR_H: '3.0', BAY_W: '4.0', WIN_HW: '0.6', WIN_HH: '0.7', PANES: '2.0', DOOR_EVERY: '999.0', BALCONY: 0, SIDE_BLANK: '0.5', RETAIL: 0,
};

const KIND_DEFINES: Record<ArchetypeFacadeKind, Record<string, string | number>> = {
  blok: { KIND: 1, FLOOR_H: '2.8', BAY_W: '3.0', WIN_HW: '0.6', WIN_HH: '0.7', PANES: '2.0', DOOR_EVERY: '4.0', BALCONY: 1, SIDE_BLANK: '0.6' },
  public: { KIND: 2, FLOOR_H: '3.6', BAY_W: '3.2', WIN_HW: '1.05', WIN_HH: '0.95', PANES: '3.0', DOOR_EVERY: '999.0', BALCONY: 0, SIDE_BLANK: '0.3' },
  hall: { KIND: 3, BAY_W: '6.0', RETAIL: 0 },
  retail: { KIND: 3, BAY_W: '5.0', RETAIL: 1 },
  garage: { KIND: 4, BAY_W: '3.0' },
  church: { KIND: 5, BAY_W: '4.2' },
};

export interface ArchetypeFacadeOptions {
  kind: ArchetypeFacadeKind;
  wall: string;
  trim?: string;
  accent?: string;
}

export function createArchetypeFacade(opts: ArchetypeFacadeOptions): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    emissive: 0xffe4a0,
    emissiveIntensity: 0.04,
    roughness: opts.kind === 'hall' || opts.kind === 'retail' ? 0.6 : 0.86,
    metalness: opts.kind === 'hall' || opts.kind === 'retail' ? 0.25 : 0.02,
  });
  return proceduralize(mat, {
    key: `arch-facade-${opts.kind}`,
    pars: FACADE_PARS + ARCH_PARS,
    body: ARCH_BODY,
    // Every macro is defined for every kind (the preprocessor must never meet an unknown one)
    defines: { ...BASE_DEFINES, ...KIND_DEFINES[opts.kind], WIN_FRAME: C('#f2f2ef') },
    emissive: true,
    uniforms: {
      uWall: { value: new THREE.Color(opts.wall) },
      uTrim: { value: new THREE.Color(opts.trim ?? '#f3f1ea') },
      uAccent: { value: new THREE.Color(opts.accent ?? '#5c3b24') },
    },
  });
}
