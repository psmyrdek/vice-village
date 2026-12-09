// House collider/solid/asphalt oracle shared by the world audit and its sensitivity
// suite. Reports carry a stable ID, chunk, coordinates, road, category, measured
// metres and severity; 'certain' means invisible-wall/ghost evidence, 'review' means
// suspicion needing judgement. Tolerances are documented per check; they are never
// raised to turn a finding green.
import * as THREE from 'three';

// Exact distance from a segment to an axis-aligned rectangle in the wall's local metre frame.
const pointSegment = (p, a, b) => {
  const dx = b.x - a.x, dz = b.z - a.z, l = dx * dx + dz * dz;
  const t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.z - a.z - t * dz);
};

function segmentDistance(a, b, c, d) {
  const cross = (p, q, r) => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  if (cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0 &&
    Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)) <= Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) &&
    Math.max(Math.min(a.z, b.z), Math.min(c.z, d.z)) <= Math.min(Math.max(a.z, b.z), Math.max(c.z, d.z))) return 0;
  return Math.min(pointSegment(a, c, d), pointSegment(b, c, d), pointSegment(c, a, b), pointSegment(d, a, b));
}

function rectangleRoad(corners, r) {
  const a = { x: r.x1, z: r.z1 }, b = { x: r.x2, z: r.z2 };
  const signs = corners.map((p, i) => {
    const q = corners[(i + 1) % 4];
    return (q.x - p.x) * (a.z - p.z) - (q.z - p.z) * (a.x - p.x);
  });
  if (signs.every(s => s >= 0) || signs.every(s => s <= 0)) return 0;
  return Math.min(...corners.map((p, i) => segmentDistance(p, corners[(i + 1) % 4], a, b)));
}

function corners(c) {
  if (!c.oriented) return [{ x: c.minX, z: c.minZ }, { x: c.maxX, z: c.minZ }, { x: c.maxX, z: c.maxZ }, { x: c.minX, z: c.maxZ }];
  const o = c.oriented;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z]) => ({
    x: o.x + x * o.halfW * o.cos + z * o.halfD * o.sin,
    z: o.z - x * o.halfW * o.sin + z * o.halfD * o.cos,
  }));
}

/** Oriented-rectangle pair: SAT overlap depth, or 0 when separated in XZ. */
function boxBoxDepth(a, b) {
  const ca = corners(a), cb = corners(b);
  const axes = [];
  for (const poly of [ca, cb]) for (let i = 0; i < 4; i++) {
    const p = poly[i], q = poly[(i + 1) % 4];
    const len = Math.hypot(q.x - p.x, q.z - p.z) || 1;
    axes.push({ x: -(q.z - p.z) / len, z: (q.x - p.x) / len });
  }
  let depth = Infinity;
  for (const ax of axes) {
    const pa = ca.map(p => p.x * ax.x + p.z * ax.z), pb = cb.map(p => p.x * ax.x + p.z * ax.z);
    const overlap = Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb));
    if (overlap <= 0) return 0;
    depth = Math.min(depth, overlap);
  }
  return depth;
}

export function createHouseAuditor(m, { roads, renderedRoads, movers }) {
  const reports = [];
  const houses = [];
  const counters = { buildings: 0, instances: 0, colliders: 0, moverClearanceChecks: 0, relocatedHouses: 0, maxRelocationM: 0 };

  function auditScene(built, chunk) {
    const { group, colliders } = built;
    group.updateMatrixWorld(true);
    const walls = new Map();
    group.traverse(mesh => {
      if (!mesh.isInstancedMesh || mesh.userData.collisionRole !== 'wall') return;
      counters.instances += mesh.count;
      mesh.geometry.computeBoundingBox();
      const bounds = mesh.geometry.boundingBox;
      for (let i = 0; i < mesh.count; i++) {
        const local = new THREE.Matrix4();
        mesh.getMatrixAt(i, local);
        const matrix = mesh.matrixWorld.clone().multiply(local), inverse = matrix.clone().invert();
        const scale = new THREE.Vector3().setFromMatrixScale(matrix);
        const centre = new THREE.Vector3().setFromMatrixPosition(matrix);
        const points = [[bounds.min.x, bounds.min.z], [bounds.max.x, bounds.min.z], [bounds.max.x, bounds.max.z], [bounds.min.x, bounds.max.z]].map(([x, z]) => {
          const p = new THREE.Vector3(x, bounds.min.y, z).applyMatrix4(matrix);
          return { x: p.x, z: p.z };
        });
        walls.set(mesh.userData.sourceIds[i], { inverse, bounds, scale, centre, points });
      }
    });
    counters.buildings += walls.size;
    counters.colliders += colliders.length;
    const byId = new Map();
    for (const c of colliders) if (c.sourceId) byId.set(c.sourceId, c);
    for (const [id, wall] of walls) {
      const c = byId.get(id) ?? colliders.find(c => !c.sourceId &&
        Math.hypot((c.minX + c.maxX) / 2 - wall.centre.x, (c.minZ + c.maxZ) / 2 - wall.centre.z) < 0.01);
      const add = (category, metres, road = null, severity = 'certain') => reports.push({
        id, chunk, x: +wall.centre.x.toFixed(3), z: +wall.centre.z.toFixed(3),
        road, category, metres: +metres.toFixed(4), severity,
      });
      if (!c) { add('missing-wall-collider', 1); continue; }
      houses.push({ id, chunk, collider: c, centre: wall.centre });
      const origin = id.slice('house:'.length).split(',').map(Number);
      const relocation = Math.hypot(wall.centre.x - origin[0], wall.centre.z - origin[1]);
      if (relocation > 0.001) {
        counters.relocatedHouses++;
        counters.maxRelocationM = Math.max(counters.maxRelocationM, relocation);
        // Relocation must never drop a retained house into the lake.
        if (m.isPointInLake(wall.centre.x, wall.centre.z)) add('relocated-into-water', 1);
      }
      const coverage = corners(c);
      for (const p of wall.points) {
        const signs = coverage.map((a, i) => {
          const b = coverage[(i + 1) % coverage.length];
          return (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
        });
        if (!signs.every(s => s >= -1e-8) && !signs.every(s => s <= 1e-8)) {
          const gap = Math.min(...coverage.map((a, i) => pointSegment(p, a, coverage[(i + 1) % coverage.length])));
          if (gap > 0.1) add('solid-outside-collider', gap);
        }
      }
      const excess = Math.max(...corners(c).map(p => {
        const v = new THREE.Vector3(p.x, wall.centre.y, p.z).applyMatrix4(wall.inverse);
        return Math.hypot(Math.max(wall.bounds.min.x - v.x, 0, v.x - wall.bounds.max.x) * wall.scale.x,
          Math.max(wall.bounds.min.z - v.z, 0, v.z - wall.bounds.max.z) * wall.scale.z);
      }));
      // 10 cm covers the actual 6 cm foundation lip and Float32 instance quantisation.
      if (excess > 0.1) add('collider-outside-solid', excess);
      for (const hit of renderedRoads.intersections(wall.points, c.minY ?? wall.centre.y - wall.scale.y / 2 - 2, c.maxY ?? wall.centre.y + wall.scale.y / 2)) {
        add('rendered-asphalt-overlap', hit.metres, hit.road, hit.severity);
      }
      for (const r of roads) {
        if (Math.min(r.x1, r.x2) > c.maxX + 20 || Math.max(r.x1, r.x2) < c.minX - 20 ||
          Math.min(r.z1, r.z2) > c.maxZ + 20 || Math.max(r.z1, r.z2) < c.minZ - 20) continue;
        const solidDistance = rectangleRoad(wall.points, r);
        for (const mover of movers) {
          counters.moverClearanceChecks++;
          // Interior straight-road sweep: front/rear centres together cover the segment.
          // Junction steering and dead-end overrun require the separate physics fixtures.
          if (solidDistance < mover.radius - 0.1) add(`mover-clearance:${mover.id}`, mover.radius - solidDistance, r.id, 'review');
        }
        const gap = solidDistance - r.width / 2;
        if (gap >= -0.1) continue;
        const roadY = m.getBridgeDeckHeight(wall.centre.x, wall.centre.z) ?? m.getTerrainHeight(wall.centre.x, wall.centre.z);
        const wallBottom = wall.centre.y - wall.scale.y / 2;
        const separated = roadY + 1.8 < wallBottom || roadY > wallBottom + wall.scale.y + 0.5;
        add(separated ? 'road-height-separation' : 'solid-on-carriageway', -gap, r.id, separated ? 'review' : 'certain');
      }
    }
    // Colliders carrying a house sourceId must have the wall they claim to enclose.
    for (const c of colliders) {
      if (!c.sourceId?.startsWith('house:') || walls.has(c.sourceId)) continue;
      reports.push({
        id: c.sourceId, chunk, x: +((c.minX + c.maxX) / 2).toFixed(3), z: +((c.minZ + c.maxZ) / 2).toFixed(3),
        road: null, category: 'orphan-collider', metres: 1, severity: 'certain',
      });
    }
  }

  /** Retained-house colliders against each other across every scene, XZ depth + height. */
  function auditHousePairs(overlapSink) {
    const cell = 36; // wider than any two overlapping house colliders' centre distance
    const grid = new Map();
    for (const h of houses) {
      const key = `${Math.floor(h.centre.x / cell)}_${Math.floor(h.centre.z / cell)}`;
      (grid.get(key) ?? grid.set(key, []).get(key)).push(h);
    }
    const seen = new Set();
    for (const h of houses) {
      const cx = Math.floor(h.centre.x / cell), cz = Math.floor(h.centre.z / cell);
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        for (const o of grid.get(`${cx + dx}_${cz + dz}`) ?? []) {
          if (o === h) continue;
          // Roof/tower/chimney children carry the same OSM way id as their
          // parent building; a building overlapping its own parts is not a defect.
          if (h.osmId && h.osmId === o.osmId) continue;
          // Position-independent pair id so a moved house keeps the same
          // pair identity as before it moved.
          const hk = h.osmId || h.id;
          const ok = o.osmId || o.id;
          const pairKey = hk < ok ? `${hk}|${ok}` : `${ok}|${hk}`;
          if (seen.has(pairKey)) continue;
          seen.add(pairKey);
          const a = h.collider, b = o.collider;
          if (a.maxX < b.minX || a.minX > b.maxX || a.maxZ < b.minZ || a.minZ > b.maxZ) continue;
          const ay0 = a.minY ?? -Infinity, ay1 = a.maxY ?? Infinity;
          const by0 = b.minY ?? -Infinity, by1 = b.maxY ?? Infinity;
          const heightOverlap = Math.min(ay1, by1) - Math.max(ay0, by0);
          if (heightOverlap <= 0) continue; // stacked solids keep their own height interval
          const depth = boxBoxDepth(a, b);
          // 0.24 m = two foundation lips touching; beyond that two houses share ground.
          if (depth > 0.24) {
            const report = {
              id: pairKey, chunk: `${h.chunk}+${o.chunk}`,
              x: +h.centre.x.toFixed(3), z: +h.centre.z.toFixed(3),
              road: null, category: 'house-house-overlap', metres: +depth.toFixed(4), severity: 'review',
            };
            if (overlapSink) overlapSink.push(report);
            else reports.push(report);
          }
        }
      }
    }
  }

  return { auditScene, auditHousePairs, reports, counters, houses };
}

export { rectangleRoad, corners, boxBoxDepth };
