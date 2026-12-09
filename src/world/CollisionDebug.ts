import * as THREE from 'three';
import type { ColliderBox } from './mapData';
import { circleBoxContact } from './CollisionGeometry';

/** Opt-in developer overlay. One reusable draw, max 128 obstacles, 5 Hz rebuild.
 * `hits` identifies the actual shapes touching the mover. No DOM or logging. */
export class CollisionDebug {
  public readonly hits: string[] = [];
  private readonly positions = new Float32Array(128 * 24 * 3);
  private readonly colors = new Float32Array(128 * 24 * 3);
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material = new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false });
  private readonly lines: THREE.LineSegments;
  private nextUpdate = 0;
  constructor(scene: THREE.Scene) {
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    this.lines = new THREE.LineSegments(this.geometry, this.material);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 1000;
    scene.add(this.lines);
  }
  public update(time: number, x: number, y: number, z: number, heading: number, radius: number, span: number,
    getColliders: () => ColliderBox[]): void {
    if (time < this.nextUpdate) return;
    this.nextUpdate = time + 0.2;
    this.hits.length = 0;
    // Never reorder the caller's live collider list; sort a shallow copy.
    const colliders = [...getColliders()].sort((a,b) => Math.hypot((a.minX+a.maxX)/2-x,(a.minZ+a.maxZ)/2-z) - Math.hypot((b.minX+b.maxX)/2-x,(b.minZ+b.maxZ)/2-z)).slice(0,128);
    let vertex = 0;
    for (const c of colliders) {
      const hit = [-span, span].some(off => circleBoxContact(x - Math.sin(heading)*off,z - Math.cos(heading)*off,radius,c,y+0.7));
      if (hit) this.hits.push(c.sourceId ?? c.label ?? `obstacle:${c.minX},${c.minZ}`);
      const o = c.oriented;
      const cx = o?.x ?? (c.minX+c.maxX)/2, cz = o?.z ?? (c.minZ+c.maxZ)/2;
      const hw = o?.halfW ?? (c.maxX-c.minX)/2, hd = o?.halfD ?? (c.maxZ-c.minZ)/2;
      const cos = o?.cos ?? 1, sin = o?.sin ?? 0;
      const corners: Array<[number, number]> = c.circle !== undefined
        ? Array.from({ length: 12 }, (_, i) => {
            const a = (i / 12) * Math.PI * 2;
            const cr = c.circle!;
            return [Math.cos(a) * cr, Math.sin(a) * cr];
          })
        : [[-hw,-hd],[hw,-hd],[hw,hd],[-hw,hd]];
      const round = c.circle !== undefined;
      const edges = round ? corners.length : 4;
      for (let edge=0;edge<edges;edge++) for (const index of [edge,(edge+1)%corners.length]) {
        const [lx,lz] = corners[index];
        const base=vertex++*3;
        this.positions[base]= round ? cx+lx : cx+lx*cos+lz*sin;
        this.positions[base+1]=Math.max(c.minY ?? y,y)+0.1;
        this.positions[base+2]= round ? cz+lz : cz-lx*sin+lz*cos;
        this.colors[base]=hit?1:0; this.colors[base+1]=hit?0:1; this.colors[base+2]=0.2;
      }
    }
    this.geometry.setDrawRange(0,vertex);
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
  }
  public setVisible(visible: boolean): void { this.lines.visible = visible; if (!visible) this.hits.length = 0; }
  public dispose(): void {
    this.lines.removeFromParent(); this.geometry.dispose(); this.material.dispose(); this.hits.length=0;
  }
}
