import { dustWithSnow } from './SnowCover';
import { freeCanvasOnceUploaded } from './textureWarm';
import * as THREE from 'three';
import { ColliderBox, FOOTBALL_PITCH } from './mapData';

export interface FootballPitchResult {
  group: THREE.Group;
  colliders: ColliderBox[];
  lightMaterials: THREE.MeshStandardMaterial[];
}

/** Procedural mowed-stripe pitch turf with full regulation white markings. */
function createPitchTexture(): THREE.CanvasTexture {
  const w = 2048;
  const h = 1280;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Base apron grass
  ctx.fillStyle = '#3b7a2c';
  ctx.fillRect(0, 0, w, h);

  // Alternating mowed grass stripes across the playing area
  const stripes = 18;
  const padX = w * 0.04;
  const padY = h * 0.055;
  const fieldW = w - padX * 2;
  const fieldH = h - padY * 2;
  const stripeW = fieldW / stripes;
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#448a32' : '#387629';
    ctx.fillRect(padX + i * stripeW, padY, stripeW + 0.5, fieldH);
  }

  // Subtle natural turf grain & worn goalmouth patches
  for (let i = 0; i < 6000; i++) {
    const gx = Math.random() * w;
    const gy = Math.random() * h;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.035)';
    ctx.fillRect(gx, gy, 4, 2);
  }
  for (const gx of [padX + 18, w - padX - 18]) {
    const grad = ctx.createRadialGradient(gx, h / 2, 8, gx, h / 2, 78);
    grad.addColorStop(0, 'rgba(126, 108, 66, 0.42)');
    grad.addColorStop(1, 'rgba(126, 108, 66, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(gx, h / 2, 78, 0, Math.PI * 2);
    ctx.fill();
  }

  // Crisp regulation white pitch lines
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.94)';
  ctx.fillStyle = 'rgba(248, 250, 252, 0.94)';
  ctx.lineWidth = 7;

  // Outer touchlines & goal lines
  ctx.strokeRect(padX, padY, fieldW, fieldH);

  // Halfway line & center circle
  const midX = w / 2;
  const midY = h / 2;
  const mPerPxX = fieldW / FOOTBALL_PITCH.fieldLength;
  const mPerPxY = fieldH / FOOTBALL_PITCH.fieldWidth;
  const centerR = 9.15 * ((mPerPxX + mPerPxY) * 0.5);

  ctx.beginPath();
  ctx.moveTo(midX, padY);
  ctx.lineTo(midX, padY + fieldH);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(midX, midY, centerR, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(midX, midY, 8, 0, Math.PI * 2);
  ctx.fill();

  // Penalty areas (16.5 m deep × 40.3 m wide) & 6-yard boxes (5.5 m × 18.3 m)
  const penW = 16.5 * mPerPxX;
  const penH = 38.0 * mPerPxY;
  const boxW = 5.5 * mPerPxX;
  const boxH = 18.3 * mPerPxY;
  const penSpotOff = 11.0 * mPerPxX;

  // Left penalty area
  ctx.strokeRect(padX, midY - penH / 2, penW, penH);
  ctx.strokeRect(padX, midY - boxH / 2, boxW, boxH);
  ctx.beginPath();
  ctx.arc(padX + penSpotOff, midY, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(padX + penSpotOff, midY, centerR, -0.64, 0.64);
  ctx.stroke();

  // Right penalty area
  ctx.strokeRect(padX + fieldW - penW, midY - penH / 2, penW, penH);
  ctx.strokeRect(padX + fieldW - boxW, midY - boxH / 2, boxW, boxH);
  ctx.beginPath();
  ctx.arc(padX + fieldW - penSpotOff, midY, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(padX + fieldW - penSpotOff, midY, centerR, Math.PI - 0.64, Math.PI + 0.64);
  ctx.stroke();

  // Corner arcs
  const cornerR = 1.6 * mPerPxX;
  ctx.beginPath();
  ctx.arc(padX, padY, cornerR, 0, Math.PI / 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(padX + fieldW, padY, cornerR, Math.PI / 2, Math.PI);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(padX + fieldW, padY + fieldH, cornerR, Math.PI, Math.PI * 1.5);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(padX, padY + fieldH, cornerR, Math.PI * 1.5, Math.PI * 2);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.name = 'football-turf';
  freeCanvasOnceUploaded(tex);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Semi-transparent mesh net texture for goals and ball-catch fences. */
function createNetTexture(color: string, cells: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  const step = size / cells;
  for (let i = 0; i <= cells; i++) {
    const p = i * step;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Builds the Zarzecze village football pitch off ul. Sportowa:
 *  - Striped mowed turf with regulation white markings on a flat graded pad
 *  - Two full-size goals with woven nets
 *  - Corner flags, ball-catch fences behind each goal, team dugouts, wooden bleachers
 *  - 4 corner floodlight masts (glowing at dusk/night) and a match ball on the center spot
 */
export function buildFootballPitch(): FootballPitchResult {
  const group = new THREE.Group();
  group.name = 'football-pitch';
  const colliders: ColliderBox[] = [];
  const lightMaterials: THREE.MeshStandardMaterial[] = [];

  const { cx, cz, rot, padY, halfL, halfW, fieldLength, fieldWidth } = FOOTBALL_PITCH;
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);

  // Local (lx along pitch length, lz across pitch width) -> world (wx, wz)
  // Matches Object3D.rotation.y = rot: wx = cx + lx*cosR + lz*sinR, wz = cz - lx*sinR + lz*cosR
  const toWorld = (lx: number, lz: number): [number, number] => [
    cx + lx * cosR + lz * sinR,
    cz - lx * sinR + lz * cosR,
  ];
  const addLocalCollider = (lx: number, lz: number, rX: number, rZ: number, label: string) => {
    const [wx, wz] = toWorld(lx, lz);
    const halfX = Math.abs(rX * cosR) + Math.abs(rZ * sinR);
    const halfZ = Math.abs(rX * sinR) + Math.abs(rZ * cosR);
    colliders.push({
      minX: wx - halfX,
      maxX: wx + halfX,
      minZ: wz - halfZ,
      maxZ: wz + halfZ,
      label,
    });
  };

  const root = new THREE.Group();
  root.position.set(cx, padY, cz);
  root.rotation.y = rot;
  group.add(root);

  // 1. Striped turf surface sitting cleanly on the flat graded pad
  const turfTex = createPitchTexture();
  const turfMat = new THREE.MeshStandardMaterial({
    map: turfTex,
    roughness: 0.92,
    metalness: 0,
  });
  dustWithSnow(turfMat, 0.6); // trodden, so the lines stay readable
  const turfGeo = new THREE.PlaneGeometry(halfL * 2, halfW * 2);
  turfGeo.rotateX(-Math.PI / 2);
  const turfMesh = new THREE.Mesh(turfGeo, turfMat);
  turfMesh.position.y = 0.06;
  turfMesh.receiveShadow = true;
  root.add(turfMesh);

  // 2. Full-size goals (7.32 m wide × 2.44 m tall × 2.1 m deep) at both ends
  const postMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.35, metalness: 0.25 });
  const netTex = createNetTexture('rgba(241, 245, 249, 0.85)', 8);
  netTex.repeat.set(3, 1.5);
  const netMat = new THREE.MeshStandardMaterial({
    map: netTex,
    transparent: true,
    side: THREE.DoubleSide,
    roughness: 0.9,
    depthWrite: false,
  });

  const goalW = 7.32;
  const goalH = 2.44;
  const goalD = 2.1;
  const postGeo = new THREE.CylinderGeometry(0.06, 0.06, goalH, 8);
  const barGeo = new THREE.CylinderGeometry(0.06, 0.06, goalW + 0.12, 8);
  barGeo.rotateX(Math.PI / 2);
  const backGeo = new THREE.PlaneGeometry(goalD, goalH);
  const sideNetGeo = new THREE.PlaneGeometry(goalD, goalH);

  for (const side of [-1, 1] as const) {
    const gx = side * (fieldLength / 2);
    const goal = new THREE.Group();
    goal.position.set(gx, 0.06, 0);

    // Front posts & crossbar
    for (const pz of [-goalW / 2, goalW / 2]) {
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set(0, goalH / 2, pz);
      post.castShadow = true;
      goal.add(post);

      // Rear ground stanchion
      const backPost = new THREE.Mesh(postGeo, postMat);
      backPost.position.set(side * goalD, goalH / 2 - 0.12, pz);
      backPost.scale.y = 0.9;
      goal.add(backPost);

      addLocalCollider(gx, pz, 0.22, 0.22, 'Słupek bramki');
    }
    const bar = new THREE.Mesh(barGeo, postMat);
    bar.position.set(0, goalH, 0);
    bar.castShadow = true;
    goal.add(bar);

    // Back net
    const backNet = new THREE.Mesh(new THREE.PlaneGeometry(goalW, goalH), netMat);
    backNet.position.set(side * goalD, goalH / 2, 0);
    backNet.rotation.y = Math.PI / 2;
    goal.add(backNet);

    // Top net
    const topNet = new THREE.Mesh(new THREE.PlaneGeometry(goalD, goalW), netMat);
    topNet.position.set(side * (goalD / 2), goalH, 0);
    topNet.rotation.x = Math.PI / 2;
    goal.add(topNet);

    // Side nets
    for (const pz of [-goalW / 2, goalW / 2]) {
      const sNet = new THREE.Mesh(sideNetGeo, netMat);
      sNet.position.set(side * (goalD / 2), goalH / 2, pz);
      goal.add(sNet);
    }

    // Back of goal collider so vehicles don't drive cleanly through the net
    addLocalCollider(gx + side * goalD, 0, 0.3, goalW / 2, 'Bramka');

    root.add(goal);
  }
  backGeo.dispose();

  // 3. Corner flags
  const flagPoleGeo = new THREE.CylinderGeometry(0.025, 0.025, 1.5, 6);
  const flagGeo = new THREE.PlaneGeometry(0.45, 0.3);
  const flagMat = new THREE.MeshStandardMaterial({ color: 0xe11d48, side: THREE.DoubleSide, roughness: 0.7 });
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const fx = sx * (fieldLength / 2);
      const fz = sz * (fieldWidth / 2);
      const pole = new THREE.Mesh(flagPoleGeo, postMat);
      pole.position.set(fx, 0.81, fz);
      root.add(pole);
      const cloth = new THREE.Mesh(flagGeo, flagMat);
      cloth.position.set(fx + 0.22, 1.38, fz);
      root.add(cloth);
    }
  }

  // 4. Ball-catch fences behind both goals (5 m high green mesh)
  const fencePostMat = new THREE.MeshStandardMaterial({ color: 0x1e3a2f, roughness: 0.7, metalness: 0.35 });
  const fenceTex = createNetTexture('rgba(30, 58, 47, 0.72)', 10);
  fenceTex.repeat.set(6, 2);
  const fenceMeshMat = new THREE.MeshStandardMaterial({
    map: fenceTex,
    transparent: true,
    side: THREE.DoubleSide,
    roughness: 0.85,
    depthWrite: false,
  });
  const fenceH = 5.2;
  const fenceW = 24;
  const fencePostGeo = new THREE.CylinderGeometry(0.07, 0.08, fenceH, 6);
  for (const side of [-1, 1]) {
    const fx = side * (halfL - 0.8);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(fenceW, fenceH), fenceMeshMat);
    mesh.position.set(fx, fenceH / 2 + 0.06, 0);
    mesh.rotation.y = Math.PI / 2;
    root.add(mesh);

    for (let z = -fenceW / 2; z <= fenceW / 2; z += 4) {
      const p = new THREE.Mesh(fencePostGeo, fencePostMat);
      p.position.set(fx, fenceH / 2 + 0.06, z);
      p.castShadow = true;
      root.add(p);
    }
    addLocalCollider(fx, 0, 0.35, fenceW / 2, 'Piłkochwyt');
  }

  // 5. Two covered team dugouts on the north touchline (-Z side, facing ul. Sportowa)
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5, metalness: 0.6 });
  const canopyMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    transparent: true,
    opacity: 0.48,
    roughness: 0.25,
    side: THREE.DoubleSide,
  });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x92623a, roughness: 0.85 });

  for (const dx of [-13, 13]) {
    const dz = -(halfW - 1.4);
    const dug = new THREE.Group();
    dug.position.set(dx, 0.06, dz);

    const bench = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.1, 0.45), woodMat);
    bench.position.set(0, 0.48, -0.35);
    bench.castShadow = true;
    dug.add(bench);

    const backWall = new THREE.Mesh(new THREE.BoxGeometry(5.4, 2.0, 0.08), canopyMat);
    backWall.position.set(0, 1.0, -0.78);
    dug.add(backWall);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(5.5, 0.08, 1.35), canopyMat);
    roof.position.set(0, 2.02, -0.15);
    roof.rotation.x = 0.12;
    dug.add(roof);

    for (const px of [-2.6, 0, 2.6]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.05, 0.08), frameMat);
      post.position.set(px, 1.02, -0.78);
      dug.add(post);
    }
    root.add(dug);
    addLocalCollider(dx, dz - 0.2, 2.8, 0.85, 'Ławka rezerwowych');
  }

  // 6. Small 3-tier wooden spectator bleachers along the north touchline center
  const bleacherZ = -(halfW + 1.5);
  const bleacherGroup = new THREE.Group();
  bleacherGroup.position.set(0, 0.06, bleacherZ);
  for (let tier = 0; tier < 3; tier++) {
    const seat = new THREE.Mesh(new THREE.BoxGeometry(14, 0.12, 0.55), woodMat);
    seat.position.set(0, 0.45 + tier * 0.45, -tier * 0.65);
    seat.castShadow = true;
    seat.receiveShadow = true;
    bleacherGroup.add(seat);
  }
  for (const sx of [-6.4, -2.1, 2.1, 6.4]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.35, 1.9), frameMat);
    leg.position.set(sx, 0.68, -0.65);
    bleacherGroup.add(leg);
  }
  root.add(bleacherGroup);
  addLocalCollider(0, bleacherZ - 0.65, 7.1, 1.1, 'Trybuna');

  // 7. Four corner floodlight masts (glowing warmly at dusk/night via windowMaterials)
  const mastMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.45, metalness: 0.7 });
  const lampMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    emissive: new THREE.Color(0xfff4d6),
    emissiveIntensity: 0,
    roughness: 0.3,
  });
  lightMaterials.push(lampMat);

  const mastH = 12.5;
  const mastGeo = new THREE.CylinderGeometry(0.14, 0.24, mastH, 8);
  const lampBarGeo = new THREE.BoxGeometry(1.9, 0.55, 0.25);

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const mx = sx * (halfL - 1.2);
      const mz = sz * (halfW - 1.2);
      const mast = new THREE.Mesh(mastGeo, mastMat);
      mast.position.set(mx, mastH / 2 + 0.06, mz);
      mast.castShadow = true;
      root.add(mast);

      const head = new THREE.Mesh(lampBarGeo, lampMat);
      head.position.set(mx, mastH + 0.15, mz);
      head.lookAt(root.localToWorld(new THREE.Vector3(0, 0, 0)));
      // Keep local orientation aimed inward toward pitch center
      head.rotation.set(0.35, Math.atan2(-mx, -mz), 0);
      root.add(head);

      addLocalCollider(mx, mz, 0.35, 0.35, 'Maszt oświetleniowy');
    }
  }

  // 8. Classic football resting on the center spot
  const ball = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.24, 1),
    new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.55 })
  );
  ball.name = 'pitch-ball'; // put away while a match is on
  ball.position.set(0, 0.3, 0);
  ball.castShadow = true;
  root.add(ball);

  return { group, colliders, lightMaterials };
}
