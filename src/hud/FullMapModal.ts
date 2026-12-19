import { CarState } from '../vehicle/CarPhysics';
import {
  clampToPlayableArea,
  findNearestRoadPoint,
  getTerrainHeight,
  isPointInLake,
} from '../world/mapData';
import { climbStart, corridorById } from '../world/corridors';
import type { PlayerLocation, StreetLocator } from '../world/StreetLocator';
import { moverIconSvg } from './moverIcons';

export interface TrailheadJump {
  id: string;
  x: number;
  z: number;
  label: string;
  title: string;
}

export interface FullMapHost {
  locator: StreetLocator;
  dpr: number;
  landColor: string;
  radarWrap: HTMLElement;
  canToggleWithKey: () => boolean;
  showToast: (text: string, ms?: number) => void;
  paintMap: (ctx: CanvasRenderingContext2D, w: number, h: number, cx: number, cz: number, k: number, dpr: number) => void;
  drawOverlays: (ctx: CanvasRenderingContext2D, w: number, h: number, cx: number, cz: number, k: number, dpr: number) => void;
  drawPlayerDot: (ctx: CanvasRenderingContext2D, angle: number) => void;
  onTeleportCar: (x: number, z: number) => void;
  onTeleportTrails: (parkId?: string) => void;
}

/**
 * Full-size interactive map modal (opened by clicking the minimap, mobile map button, or pressing M).
 * Handles pan/zoom/pinch, double-click / double-tap teleport confirmation, quick-location shortcuts,
 * and tiled offscreen sheet caching.
 */
export class FullMapModal {
  private readonly modal: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly placeEl: HTMLElement;
  private readonly scaleBar: HTMLElement;
  private readonly scaleText: HTMLElement;
  private readonly confirmEl: HTMLElement;
  private readonly confirmTitleEl: HTMLElement;
  private readonly confirmSubEl: HTMLElement;
  private readonly discoveriesEl: HTMLElement;

  private open = false;
  private teleportTarget: { x: number; z: number; mtb?: string } | null = null;
  private follow = true;
  private zoom = 0.45; // CSS pixels per world metre
  private _cx = 0;
  private _cz = 0;
  private dirty = false;

  // Offscreen sheet the full map is painted into and then panned from
  private readonly sheet = document.createElement('canvas');
  private readonly sheetCtx = this.sheet.getContext('2d', { alpha: false })!;
  private sheetCx = 0;
  private sheetCz = 0;
  private sheetK = 0;
  private sheetStale = false;
  private zoomedAt = 0;
  private sheetPaintedAt = 0;
  private carX = NaN;
  private carZ = NaN;
  private carHeading = NaN;

  private selectTrailheadJump: (j: TrailheadJump) => void;

  constructor(private readonly host: FullMapHost) {
    const modal = document.createElement('div');
    modal.className = 'map-modal hidden';
    modal.innerHTML = `
      <div class="map-card" role="dialog" aria-label="Mapa">
        <canvas class="map-canvas"></canvas>
        <div class="map-place"><span class="map-place-dot"></span><span class="map-place-name"></span></div>
        <div class="map-shortcuts" role="group" aria-label="Szybkie lokalizacje">
          <button class="map-shortcut" type="button" data-loc="osp">OSP Zarzecze</button>
          <button class="map-shortcut" type="button" data-loc="pitch">Boisko</button>
          <button class="map-shortcut" type="button" data-loc="przegibek">Passo di Przegibek</button>
          <button class="map-shortcut" type="button" data-loc="zimnik">Zimnik</button>
          <button class="map-shortcut" type="button" data-loc="skrzyczne">Skrzyczne ❄</button>
          <button class="map-shortcut" type="button" data-loc="zar">Góra Żar</button>
          <button class="map-shortcut" type="button" data-loc="kocierz">Przełęcz Kocierska</button>
          <button class="map-shortcut map-shortcut-mtb hidden" type="button" data-loc="trails"></button>
        </div>
        <button class="map-btn map-close" type="button" aria-label="Zamknij mapę" title="Zamknij (Esc)">✕</button>
        <div class="map-zoom">
          <button class="map-btn" type="button" data-zoom="1.5" aria-label="Przybliż">+</button>
          <button class="map-btn" type="button" data-zoom="0.6667" aria-label="Oddal">−</button>
        </div>
        <button class="map-btn map-locate" type="button" aria-label="Moja pozycja" title="Moja pozycja">
          <span class="map-locate-icon"></span>
        </button>
        <div class="map-teleport-confirm hidden" role="alertdialog" aria-label="Potwierdź przeskok">
          <div class="map-teleport-info">
            <div class="map-teleport-title"></div>
            <div class="map-teleport-sub"></div>
          </div>
          <div class="map-teleport-actions">
            <button class="map-teleport-btn" type="button" data-tp="cancel">Anuluj</button>
            <button class="map-teleport-btn primary" type="button" data-tp="confirm">Przeskocz tutaj</button>
          </div>
        </div>
        <div class="map-tallies"><div class="map-discoveries"></div></div>
        <div class="map-scale"><span class="map-scale-bar"></span><span class="map-scale-text"></span></div>
      </div>`;
    document.body.appendChild(modal);
    this.modal = modal;
    this.canvas = modal.querySelector('.map-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
    this.placeEl = modal.querySelector('.map-place-name') as HTMLElement;
    this.scaleBar = modal.querySelector('.map-scale-bar') as HTMLElement;
    this.scaleText = modal.querySelector('.map-scale-text') as HTMLElement;
    this.confirmEl = modal.querySelector('.map-teleport-confirm') as HTMLElement;
    this.confirmTitleEl = modal.querySelector('.map-teleport-title') as HTMLElement;
    this.confirmSubEl = modal.querySelector('.map-teleport-sub') as HTMLElement;
    this.discoveriesEl = modal.querySelector('.map-discoveries') as HTMLElement;
    const locateBtn = modal.querySelector('.map-locate') as HTMLElement;

    const clearTeleport = () => {
      if (!this.teleportTarget) return;
      this.teleportTarget = null;
      this.confirmEl.classList.add('hidden');
      this.dirty = true;
    };
    const confirmTeleport = () => {
      if (!this.teleportTarget) return;
      const { x, z, mtb } = this.teleportTarget;
      clearTeleport();
      this.setOpen(false);
      if (mtb) this.host.onTeleportTrails(mtb);
      else this.host.onTeleportCar(x, z);
    };
    modal.querySelector('[data-tp="cancel"]')!.addEventListener('click', clearTeleport);
    modal.querySelector('[data-tp="confirm"]')!.addEventListener('click', confirmTeleport);

    this.host.radarWrap.title = 'Otwórz mapę (M)';
    this.host.radarWrap.addEventListener('click', () => this.setOpen(true));
    // On touch screens the minimap is hidden behind this icon; it opens the same dialog
    const mapOpenBtn = document.getElementById('map-open-btn') as HTMLButtonElement | null;
    mapOpenBtn?.addEventListener('click', () => {
      this.setOpen(true);
      mapOpenBtn.blur(); // keep Space / Enter for driving, not for re-pressing the button
    });
    modal.querySelector('.map-close')!.addEventListener('click', () => this.setOpen(false));
    modal.addEventListener('click', (e) => {
      if (e.target === modal) this.setOpen(false);
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') {
        if (this.open && this.teleportTarget) clearTeleport();
        else this.setOpen(false);
      } else if (e.code === 'Enter' && this.open && this.teleportTarget) {
        e.preventDefault();
        confirmTeleport();
      } else if (e.code === 'KeyM' && !e.repeat && this.host.canToggleWithKey()) {
        this.setOpen(!this.open);
      }
    });

    const zoomAt = (factor: number, px?: number, py?: number) => {
      const rect = this.canvas.getBoundingClientRect();
      const next = Math.min(4, Math.max(0.04, this.zoom * factor));
      // Zooming with the wheel keeps the world point under the cursor where it is
      if (px !== undefined && py !== undefined) {
        const ox = px - rect.width / 2;
        const oy = py - rect.height / 2;
        this._cx += ox / this.zoom - ox / next;
        this._cz += oy / this.zoom - oy / next;
        this.follow = false;
      }
      this.zoom = next;
      this.zoomedAt = performance.now();
      this.sheetStale = true;
      this.dirty = true;
    };
    modal.querySelectorAll<HTMLElement>('[data-zoom]').forEach((btn) =>
      btn.addEventListener('click', () => zoomAt(Number(btn.dataset.zoom)))
    );
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        // (a trackpad's pinch comes as a wheel with Ctrl and small steps)
        zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - rect.left, e.clientY - rect.top);
      },
      { passive: false }
    );
    locateBtn.addEventListener('click', () => {
      this.follow = true;
      this.dirty = true;
    });

    // Drag to pan, two fingers to pan and zoom about the point between them; on touch screens
    // also recognise double-tap (iOS Safari does not fire dblclick reliably on a canvas with
    // touch-action: none and pointer capture).
    let drag: { id: number; x: number; y: number; dist: number } | null = null;
    const fingers = new Map<number, { x: number; y: number }>();
    let lastDragDist = 0;
    let lastTouchTap = { t: 0, x: 0, y: 0 };
    let handledTouchDoubleTapAt = 0;
    this.canvas.addEventListener('pointerdown', (e) => {
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.canvas.setPointerCapture(e.pointerId);
      this.canvas.classList.add('dragging');
      // A second finger makes it a pinch: neither of them is a tap any more
      if (fingers.size > 1) {
        drag = null;
        lastDragDist = Infinity;
        lastTouchTap.t = 0;
      } else drag = { id: e.pointerId, x: e.clientX, y: e.clientY, dist: 0 };
    });
    this.canvas.addEventListener('pointermove', (e) => {
      const finger = fingers.get(e.pointerId);
      if (finger && fingers.size === 2) {
        const [other] = [...fingers].filter(([id]) => id !== e.pointerId).map(([, f]) => f);
        const before = Math.hypot(finger.x - other.x, finger.y - other.y);
        const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
        // The middle of the two moved by half of what this one did
        this._cx -= (e.clientX - finger.x) / 2 / this.zoom;
        this._cz -= (e.clientY - finger.y) / 2 / this.zoom;
        finger.x = e.clientX;
        finger.y = e.clientY;
        const rect = this.canvas.getBoundingClientRect();
        zoomAt(after / Math.max(24, before), (finger.x + other.x) / 2 - rect.left, (finger.y + other.y) / 2 - rect.top);
        return;
      }
      if (finger) {
        finger.x = e.clientX;
        finger.y = e.clientY;
      }
      if (!drag || drag.id !== e.pointerId) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      drag.dist += Math.hypot(dx, dy);
      this._cx -= dx / this.zoom;
      this._cz -= dy / this.zoom;
      drag.x = e.clientX;
      drag.y = e.clientY;
      this.follow = false;
      this.dirty = true;
    });
    const endDrag = (e: PointerEvent) => {
      if (drag && drag.id === e.pointerId) {
        lastDragDist = drag.dist;
        if (e.type === 'pointerup' && e.pointerType !== 'mouse' && drag.dist < 10) {
          const now = performance.now();
          if (
            now - lastTouchTap.t < 360 &&
            Math.hypot(e.clientX - lastTouchTap.x, e.clientY - lastTouchTap.y) < 42
          ) {
            lastTouchTap.t = 0;
            handledTouchDoubleTapAt = now;
            const rect = this.canvas.getBoundingClientRect();
            const rawX = this._cx + (e.clientX - rect.left - rect.width / 2) / this.zoom;
            const rawZ = this._cz + (e.clientY - rect.top - rect.height / 2) / this.zoom;
            selectTeleportPoint(rawX, rawZ);
          } else {
            lastTouchTap = { t: now, x: e.clientX, y: e.clientY };
          }
        }
        drag = null;
      }
      // One finger of a pinch stays down: it pans on from where it is, and is no tap
      if (fingers.delete(e.pointerId) && fingers.size === 1) {
        const [[id, f]] = fingers;
        drag = { id, x: f.x, y: f.y, dist: Infinity };
      }
      if (fingers.size === 0) this.canvas.classList.remove('dragging');
    };
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);

    const selectTeleportPoint = (rawX: number, rawZ: number, label?: string, panTo = false) => {
      const clamped = clampToPlayableArea(rawX, rawZ, { x: rawX, z: rawZ }, 14);
      if (isPointInLake(clamped.x, clamped.z)) {
        this.host.showToast('Nie można przeskoczyć na wodę', 2000);
        return;
      }
      const road = findNearestRoadPoint(clamped.x, clamped.z);
      this.teleportTarget = { x: road.x, z: road.z };
      if (panTo) {
        this._cx = road.x;
        this._cz = road.z;
        this.follow = false;
      }
      const dist = Number.isFinite(this.carX)
        ? Math.hypot(road.x - this.carX, road.z - this.carZ)
        : 0;
      const distText = dist >= 1000 ? `${(dist / 1000).toFixed(1)} km` : `${Math.round(dist)} m`;
      const loc = this.host.locator.locate(road.x, road.z);
      this.confirmTitleEl.textContent = label ?? (loc.detail ? `${loc.title} • ${loc.detail}` : loc.title);
      this.confirmSubEl.textContent = `Odległość: ${distText}`;
      this.confirmEl.classList.remove('hidden');
      this.dirty = true;
    };

    const shortcuts: Record<string, { x: number; z: number; label: string }> = {
      osp: { x: -235, z: 247, label: 'OSP Zarzecze' },
      pitch: { x: -418, z: 686, label: 'Boisko • ul. Sportowa' },
      przegibek: { x: 1335, z: -7569, label: 'Passo di Przegibek • start (ul. Bielska)' },
    };
    const peak = corridorById('skrzyczne')?.summit;
    if (peak) {
      shortcuts.zimnik = { x: -8473.8, z: 6419.6, label: 'Dolina Zimnika • podjazd na Skrzyczne' };
      shortcuts.skrzyczne = { x: peak.x, z: peak.z, label: 'Skrzyczne • pieszo wybierz narty lub snowboard' };
    }
    // The other mountain roads, like Przegibek's: to the foot of the climb
    for (const id of ['zar', 'kocierz']) {
      const foot = climbStart(id, getTerrainHeight);
      const summit = corridorById(id)?.summit;
      if (foot && summit) shortcuts[id] = { ...foot, label: `${summit.name} • start` };
      else modal.querySelector(`[data-loc="${id}"]`)?.remove();
    }
    this.selectTrailheadJump = (j) => {
      selectTeleportPoint(j.x, j.z, j.title, true);
      if (this.teleportTarget) this.teleportTarget = { x: j.x, z: j.z, mtb: j.id };
    };
    modal.querySelectorAll<HTMLElement>('[data-loc]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const s = shortcuts[btn.dataset.loc ?? ''];
        if (s) selectTeleportPoint(s.x, s.z, s.label, true);
      })
    );

    // Double-click (desktop mouse) to snap a target pin to the nearest road and ask for confirmation
    this.canvas.addEventListener('dblclick', (e) => {
      if (lastDragDist > 6 || performance.now() - handledTouchDoubleTapAt < 450) return;
      const rect = this.canvas.getBoundingClientRect();
      const rawX = this._cx + (e.clientX - rect.left - rect.width / 2) / this.zoom;
      const rawZ = this._cz + (e.clientY - rect.top - rect.height / 2) / this.zoom;
      selectTeleportPoint(rawX, rawZ);
    });

    // The card is sized by CSS from the viewport; keep the canvas backing store in step
    new ResizeObserver(() => {
      const rect = this.canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width * this.host.dpr));
      const h = Math.max(1, Math.round(rect.height * this.host.dpr));
      if (w !== this.canvas.width || h !== this.canvas.height) {
        this.canvas.width = w;
        this.canvas.height = h;
        this.sheetK = 0; // repaint the sheet for the new size
        this.dirty = true;
      }
    }).observe(this.canvas);
  }

  public get isOpen(): boolean { return this.open; }
  public get cx(): number { return this._cx; }
  public get cz(): number { return this._cz; }

  public markDirty(resetSheet = false): void {
    if (resetSheet) this.sheetK = 0;
    this.dirty = true;
  }

  public setDiscoveryTally(found: number, total: number, complete: boolean): void {
    this.discoveriesEl.textContent = `★ ${found} / ${total}`;
    this.discoveriesEl.classList.toggle('complete', complete);
    this.dirty = true;
  }

  public setTrailheadJumps(jumps: readonly TrailheadJump[]): void {
    const group = this.modal.querySelector<HTMLElement>('.map-shortcuts');
    if (!group) return;
    group.querySelectorAll('[data-trail-park]').forEach((el) => el.remove());
    group.querySelector('[data-loc="trails"]')?.remove();
    for (const j of jumps) {
      const btn = document.createElement('button');
      btn.className = 'map-shortcut map-shortcut-mtb';
      btn.type = 'button';
      btn.dataset.trailPark = j.id;
      btn.innerHTML = `${moverIconSvg('mtb')}<span></span>`;
      btn.querySelector('span')!.textContent = j.label;
      btn.addEventListener('click', () => this.selectTrailheadJump(j));
      group.appendChild(btn);
    }
  }

  public toggle(): void { this.setOpen(!this.open); }

  public setOpen(open: boolean): void {
    if (open === this.open) return;
    this.open = open;
    this.modal.classList.toggle('hidden', !open);
    if (open) {
      this.follow = true;
      this.zoom = 0.45;
      this.dirty = true;
    } else {
      this.teleportTarget = null;
      this.confirmEl.classList.add('hidden');
    }
  }

  public setView(open: boolean, zoom?: number, cx?: number, cz?: number): void {
    this.setOpen(open);
    if (!open) return;
    if (zoom !== undefined) this.zoom = zoom;
    if (cx !== undefined && cz !== undefined) {
      this.follow = false;
      this._cx = cx;
      this._cz = cz;
    }
    this.dirty = true;
  }

  /**
   * Draws the open full-size map using an offscreen sheet larger than the view so panning only
   * slides the sheet (one image copy per frame).
   */
  public draw(car: CarState, location: PlayerLocation | null, loopTarget?: { x: number; z: number; radius: number }): void {
    if (!this.open) return;
    const x = car.position.x;
    const z = car.position.z;
    const moved =
      Math.abs(x - this.carX) > 0.2 ||
      Math.abs(z - this.carZ) > 0.2 ||
      Math.abs(car.heading - this.carHeading) > 0.01;
    const now = performance.now();
    const settle = this.sheetStale && now - this.zoomedAt > 140;
    if (!this.dirty && !moved && !settle) return;
    this.dirty = false;
    this.carX = x;
    this.carZ = z;
    this.carHeading = car.heading;
    if (this.follow) {
      this._cx = x;
      this._cz = z;
    }

    const ctx = this.ctx;
    const dpr = this.host.dpr;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const k = this.zoom * dpr;

    // Does the sheet still cover the view, at the right zoom?
    const sheet = this.sheet;
    const covers =
      this.sheetK > 0 &&
      Math.abs(this._cx - this.sheetCx) * this.sheetK + (w / 2) * (this.sheetK / k) <= sheet.width / 2 &&
      Math.abs(this._cz - this.sheetCz) * this.sheetK + (h / 2) * (this.sheetK / k) <= sheet.height / 2;
    const zoomChanged = Math.abs(this.sheetK - k) > 1e-6;
    if (zoomChanged && !this.sheetStale) {
      this.sheetStale = true;
      this.zoomedAt = now;
    }
    // Mid-zoom the view can outgrow the sheet on every wheel tick: repaint at most ~8x a second
    const midZoom = zoomChanged && now - this.zoomedAt <= 140;
    const repaint = midZoom ? !covers && now - this.sheetPaintedAt > 120 : !covers || zoomChanged || settle;
    if (repaint) {
      this.sheetPaintedAt = now;
      const sw = Math.round(w * 1.5);
      const sh = Math.round(h * 1.5);
      if (sheet.width !== sw || sheet.height !== sh) {
        sheet.width = sw;
        sheet.height = sh;
      }
      this.host.paintMap(this.sheetCtx, sw, sh, this._cx, this._cz, k, dpr);
      this.sheetCx = this._cx;
      this.sheetCz = this._cz;
      this.sheetK = k;
      this.sheetStale = false;
    }

    // Slide (and, mid-zoom, stretch) the sheet into place
    const r = k / this.sheetK;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (r !== 1) {
      ctx.fillStyle = this.host.landColor;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(
      sheet,
      w / 2 - (sheet.width / 2 + (this._cx - this.sheetCx) * this.sheetK) * r,
      h / 2 - (sheet.height / 2 + (this._cz - this.sheetCz) * this.sheetK) * r,
      sheet.width * r,
      sheet.height * r
    );

    this.host.drawOverlays(ctx, w, h, this._cx, this._cz, k, dpr);

    if (loopTarget) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(w / 2 + (loopTarget.x - this._cx) * k, h / 2 + (loopTarget.z - this._cz) * k, Math.max(13 * dpr, loopTarget.radius * k), 0, Math.PI * 2);
      ctx.strokeStyle = '#10263b';
      ctx.lineWidth = 6 * dpr;
      ctx.stroke();
      ctx.strokeStyle = '#d5ff78';
      ctx.lineWidth = 3 * dpr;
      ctx.stroke();
      ctx.restore();
    }

    // Pending teleport route line & destination pin
    if (this.teleportTarget) {
      const px = w / 2 + (x - this._cx) * k;
      const pz = h / 2 + (z - this._cz) * k;
      const tx = w / 2 + (this.teleportTarget.x - this._cx) * k;
      const tz = h / 2 + (this.teleportTarget.z - this._cz) * k;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.strokeStyle = 'rgba(26, 115, 232, 0.72)';
      ctx.lineWidth = 2.5 * dpr;
      ctx.setLineDash([7 * dpr, 6 * dpr]);
      ctx.beginPath();
      ctx.moveTo(px, pz);
      ctx.lineTo(tx, tz);
      ctx.stroke();
      ctx.setLineDash([]);

      // Target pin (halo + teardrop marker)
      ctx.setTransform(dpr, 0, 0, dpr, tx, tz);
      ctx.fillStyle = 'rgba(234, 67, 53, 0.22)';
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
      ctx.shadowBlur = 5;
      ctx.fillStyle = '#ea4335';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-10, -10, -11, -24, 0, -24);
      ctx.bezierCurveTo(11, -24, 10, -10, 0, 0);
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(0, -15, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.setTransform(dpr, 0, 0, dpr, w / 2 + (x - this._cx) * k, h / 2 + (z - this._cz) * k);
    this.host.drawPlayerDot(ctx, -car.heading); // north-up map: the cone shows which way you face
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    this.placeEl.textContent = location ? (location.detail ? `${location.title} • ${location.detail}` : location.title) : '';
    // Scale bar: a round distance close to 90 px wide
    const target = 90 / this.zoom;
    const pow = Math.pow(10, Math.floor(Math.log10(target)));
    const metres = [1, 2, 5, 10].map((m) => m * pow).filter((m) => m <= target).pop() ?? pow;
    this.scaleBar.style.width = `${(metres * this.zoom).toFixed(1)}px`;
    this.scaleText.textContent = metres >= 1000 ? `${metres / 1000} km` : `${metres} m`;
  }
}
