import { RadioStatus } from '../audio/AudioManager';
import { CarState } from '../vehicle/CarPhysics';
import { SkylineGauge } from './SkylineGauge';
import {
  BASIN_RIVERS,
  DINO_OSP_PLAZA,
  FOOTBALL_PITCH,
  HALNY_PIER,
  LAKE_POLYGON,
  LANDMARKS,
  LOWER_LAKE_POLYGON,
  OSM_BUILDINGS,
  OSM_POLYLINES,
  OSM_RAILWAYS,
  RADAR_LOCAL_ROADS,
  RADAR_LOOP_ROADS,
  ROADS,
  SHORELINE,
  clampToPlayableArea,
  findNearestRoadPoint,
  getLocationName,
  isPointInLake,
} from '../world/mapData';

// Minimap geometry, in CSS pixels
/** Touch rev bar: segments (matches --segments in mobile.css) and the bikes' full-bar speed. */
const REV_STEPS = 32;
const ROAD_BIKE_BAR_KMH = 40; // a flat-out sprint (~34 km/h) sits in the red, a descent fills it
const MTB_BAR_KMH = 30; // sprint ~25 km/h
const RADAR_SIZE = 210;
const RADAR_SCALE = 0.26; // world metres -> minimap pixels
const RADAR_VIEW_RADIUS = Math.ceil((RADAR_SIZE / 2) * Math.SQRT2); // the view rotates
const CACHE_SIZE = 640;

/** Street-map palette. */
const MAP = {
  land: '#eef0e9',
  water: '#9cc9f0',
  building: '#dcdcd4',
  pier: '#c9b79a',
  street: '#ffffff',
  streetEdge: '#c9cdd2',
  mainRoad: '#fde293',
  mainRoadEdge: '#e9b949',
  rail: '#9aa0a6',
};

/** Invented listeners' greetings ("pozdrowienia") scrolling under the station name. */
const LISTENER_GREETINGS = [
  'POZDROWIENIA DLA CAŁEGO ZARZECZA OD KIEROWCY NIEBIESKIEGO SKYLINE\'A',
  'KASIA Z ŻYWCA POZDRAWIA MAMĘ I BABCIĘ HALINKĘ',
  'EKIPA Z TRESNEJ POZDRAWIA WSZYSTKICH NA ZAPORZE',
  'MAREK Z ŁODYGOWIC ŚLE BUZIAKI DLA ŻONY ANI',
  'POZDRAWIAMY PANÓW Z OSP ZARZECZE, DZIĘKUJEMY ZA SŁUŻBĘ',
  'OLA I TOMEK POZDRAWIAJĄ ZNAJOMYCH Z PLAŻY NAD JEZIOREM ŻYWIECKIM',
  'DZIADEK STASZEK POZDRAWIA WNUKI, WRACAJCIE NA OBIAD',
  'KIEROWCY Z BESKIDZKIEJ: SZEROKOŚCI I NOGA Z GAZU PRZY PRZEJEŹDZIE KOLEJOWYM',
  'PANI BASIA ZE SKLEPU POZDRAWIA STAŁYCH KLIENTÓW',
  'ŻEGLARZE Z PRZYSTANI ŻYCZĄ WSZYSTKIM DOBREGO WIATRU',
  'MICHAŁ POZDRAWIA CHŁOPAKÓW Z WARSZTATU, DO ZOBACZENIA W PONIEDZIAŁEK',
  'ROWERZYŚCI Z BIELSKA POZDRAWIAJĄ CAŁĄ ŻYWIECCZYZNĘ',
];

export type HudVehicleMode = 'car' | 'roadbike' | 'mtb' | 'foot' | 'boat';

export class HudManager {
  private hudEl = document.getElementById('hud')!;
  private streetEl = document.getElementById('hud-street')!;
  private timeEl = document.getElementById('hud-time')!;
  private speedEl = document.getElementById('hud-speed')!;
  private gearEl = document.getElementById('hud-gear')!;
  private vehicleNameEl = document.getElementById('hud-vehicle-name')!;
  private plateEl = document.getElementById('hud-plate')!;
  private promptEl = document.getElementById('hud-prompt')!;
  private promptText = '';
  private driftEl = document.getElementById('hud-drift')!;
  private radioBannerEl = document.getElementById('radio-banner')!;
  private radioTrackEl = document.getElementById('radio-track')!;
  private radioStationEl = document.getElementById('radio-station')!;
  private radioBandEl = document.getElementById('radio-band')!;
  private radioFreqEl = document.getElementById('radio-freq')!;
  private radioUnitEl = document.getElementById('radio-unit')!;
  private radioPresetEls = Array.from(document.querySelectorAll('.hu-buttons [data-preset]'));
  private toastEl = document.getElementById('hud-toast')!;

  private radarCanvas = document.getElementById('radar-canvas') as HTMLCanvasElement;
  private radarCtx = this.radarCanvas.getContext('2d')!;
  private compassEl = document.getElementById('radar-compass') as HTMLElement;
  private readonly radarDpr = Math.min(window.devicePixelRatio || 1, 2);
  // Static map painted once for a window around the player (see renderMapCache)
  private mapCache = document.createElement('canvas');
  private mapCacheCtx = this.mapCache.getContext('2d', { alpha: false })!;
  private cacheX = NaN;
  private cacheZ = NaN;
  private lastRadarX = NaN;
  private lastRadarZ = NaN;
  private lastRadarHeading = NaN;
  // Full-size map dialog (see buildFullMap)
  private mapModal!: HTMLElement;
  private mapCanvas!: HTMLCanvasElement;
  private mapCtx!: CanvasRenderingContext2D;
  private mapPlaceEl!: HTMLElement;
  private mapScaleBar!: HTMLElement;
  private mapScaleText!: HTMLElement;
  private mapHintEl!: HTMLElement;
  private mapConfirmEl!: HTMLElement;
  private mapConfirmTitleEl!: HTMLElement;
  private mapConfirmSubEl!: HTMLElement;
  private mapOpen = false;
  private teleportTarget: { x: number; z: number } | null = null;
  private mapFollow = true;
  private mapZoom = 0.45; // CSS pixels per world metre
  private mapCx = 0;
  private mapCz = 0;
  private mapDirty = false;
  // Last HUD text values, so the DOM is only touched when something actually changed
  // (getLocationName in particular walks every road segment in the basin).
  private lastLocX = Infinity;
  private lastLocZ = Infinity;
  private lastLocName = '';
  private lastClockText = '';
  private lastSpeedText = '';
  // Offscreen sheet the full map is painted into and then panned from (see drawFullMap)
  private mapSheet = document.createElement('canvas');
  private mapSheetCtx = this.mapSheet.getContext('2d', { alpha: false })!;
  private sheetCx = 0;
  private sheetCz = 0;
  private sheetK = 0;
  private sheetStale = false;
  private mapZoomedAt = 0;
  private sheetPaintedAt = 0;
  private mapCarX = NaN;
  private mapCarZ = NaN;
  private mapCarHeading = NaN;
  // Compact outer-basin building footprints [x, z, w, d, rot] lazy-loaded for the map
  private outerBuildings: Array<[number, number, number, number, number]> = [];
  private gauge = new SkylineGauge(document.getElementById('hud-gauge') as HTMLCanvasElement);
  private speedPanelEl = document.querySelector('.hud-bottom-right')!;
  private revEl = document.getElementById('hud-rev')!;
  private lastRevStep = -1;
  private toastTimer: number | null = null;
  private radioStatus: RadioStatus | null = null;
  private radioBulletin: string | null = null;
  private vehicleMode: HudVehicleMode = 'car';

  /** Mouse clicks on the head unit: a preset 1-6 or the power button. */
  public onRadioButton?: (button: number | 'power') => void;
  /** Confirmed teleport destination from double-clicking on the full-size map. */
  public onTeleportCar?: (x: number, z: number) => void;

  constructor() {
    // Minimap canvases at device resolution so roads stay crisp on HiDPI screens
    this.radarCanvas.width = this.radarCanvas.height = Math.round(RADAR_SIZE * this.radarDpr);
    this.mapCache.width = this.mapCache.height = Math.round(CACHE_SIZE * this.radarDpr);
    this.buildFullMap();

    fetch('chunks/map-buildings.json')
      .then((res) => (res.ok ? (res.json() as Promise<Array<[number, number, number, number, number]>>) : []))
      .then((rows) => {
        if (!Array.isArray(rows) || rows.length === 0) return;
        this.outerBuildings = rows;
        this.cacheX = NaN;
        this.sheetK = 0;
        this.mapDirty = true;
      })
      .catch(() => {});

    // Keyboard shortcuts modal
    const helpModal = document.getElementById('help-modal')!;
    const helpBtn = document.getElementById('help-btn') as HTMLButtonElement;
    const setHelp = (open: boolean): void => {
      helpModal.classList.toggle('hidden', !open);
    };
    helpBtn.addEventListener('click', () => {
      setHelp(helpModal.classList.contains('hidden'));
      helpBtn.blur(); // keep Space / Enter for driving, not for re-pressing the button
    });
    document.getElementById('help-close')!.addEventListener('click', () => setHelp(false));
    helpModal.addEventListener('click', (e) => {
      if (e.target === helpModal) setHelp(false);
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') setHelp(false);
    });

    this.radioBannerEl.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-preset], [data-action]');
      if (!el) return;
      if (el.dataset.preset) this.onRadioButton?.(Number(el.dataset.preset));
      else this.onRadioButton?.('power');
    });
  }

  public show(): void {
    this.hudEl.classList.remove('hidden');
    this.hudEl.classList.add('hud-reveal');
  }

  public get inputBlocked(): boolean {
    return this.mapOpen || !document.getElementById('help-modal')!.classList.contains('hidden');
  }

  public toggleMap(): void { this.setMapOpen(!this.mapOpen); }

  public setIntroActive(active: boolean): void {
    this.hudEl.classList.toggle('intro-active', active);
  }

  /** Shows or retracts the top/bottom cinematic letterbox bars. */
  public setCinemaBars(active: boolean): void {
    document.getElementById('cinema-bars')?.classList.toggle('active', active);
  }

  public setVehicleMode(mode: HudVehicleMode): void {
    this.vehicleMode = mode;
    // The analog GT-R dial belongs to the car; everything else keeps the digital readout
    this.speedPanelEl.classList.toggle('gauge-mode', mode === 'car');
    this.gauge.resetClock();
    const labels: Record<HudVehicleMode, [string, string, string]> = {
      car: ['NISSAN SKYLINE R34', '#38bdf8', ''],
      roadbike: ['ROWER SZOSOWY', '#fb7185', 'AERO CARBON'],
      mtb: ['MTB FULL SUSPENSION', '#2dd4bf', 'ENDURO 29"'],
      foot: ['PIESZO', '#facc15', ''],
      boat: ['ŁÓDŹ MOTOROWA', '#7dd3fc', 'KŻ HALNY'],
    };
    const [name, color, plate] = labels[mode];
    this.vehicleNameEl.textContent = name;
    this.vehicleNameEl.style.color = color;
    this.plateEl.textContent = plate;
    this.plateEl.hidden = plate === '';
  }

  /**
   * Touch HUD rev bar: engine revs for the car and the boat (both report rpm), share of top
   * speed for the bikes, which have no engine. Nothing on foot (the bar is hidden there).
   * Written in whole segments and only when the count changes: it steps like a row of LEDs
   * and costs one style write per step, not one per frame.
   */
  private updateRevBar(car: CarState): void {
    if (!document.documentElement.classList.contains('touch-ui')) return;
    const mode = this.vehicleMode;
    const share =
      mode === 'car' ? (car.rpm ?? 0) / 8000
      : mode === 'boat' ? (car.rpm ?? 0) / 6700
      : mode === 'roadbike' ? Math.abs(car.speedKmh) / ROAD_BIKE_BAR_KMH
      : mode === 'mtb' ? Math.abs(car.speedKmh) / MTB_BAR_KMH
      : 0;
    const step = Math.round(Math.min(1, Math.max(0, share)) * REV_STEPS);
    if (step === this.lastRevStep) return;
    this.lastRevStep = step;
    this.revEl.style.setProperty('--rev', `${(step / REV_STEPS) * 100}%`);
  }

  /** Hides the speed panel while the in-car camera shows the real dashboard gauges. */
  public setSpeedPanelHidden(hidden: boolean): void {
    this.speedPanelEl.classList.toggle('cockpit-hidden', hidden);
  }

  /** Context hint for the interaction key (e.g. "F: wsiądź"); null hides it. */
  public setPrompt(text: string | null): void {
    const next = text ?? '';
    if (next === this.promptText) return;
    this.promptText = next;
    if (next) {
      const [key, ...rest] = next.split(':');
      this.promptEl.innerHTML = '';
      const kbd = document.createElement('kbd');
      kbd.textContent = key.trim();
      this.promptEl.append(kbd, document.createTextNode(rest.join(':').trim()));
    }
    this.promptEl.classList.toggle('hidden', !next);
  }

  public setRadioStatus(status: RadioStatus): void {
    this.radioBannerEl.classList.toggle('active', status.enabled);
    // Station name is the fixed main line; tuning data sits small beside it
    this.radioStationEl.textContent = status.stationName.toUpperCase();
    this.radioBandEl.textContent = status.band;
    this.radioFreqEl.textContent = status.frequency;
    this.radioUnitEl.hidden = !/^[\d.]+$/.test(status.frequency);
    this.radioPresetEls.forEach((el, i) => el.classList.toggle('hu-lit', i + 1 === status.preset));

    this.radioStatus = status;
    this.renderRadioStrip(false);
  }

  /**
   * Puts a bulletin (e.g. a weather change) on the radio strip as the very next message.
   * With the radio off it is kept and leads the strip as soon as a station is on air.
   */
  public announceOnRadio(message: string): void {
    // The segment display has no emoji: keep letters, digits and basic punctuation only
    this.radioBulletin = message
      .replace(/[^\p{L}\p{N}\s.,:!?()\-]/gu, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase();
    const state = this.radioStatus?.state;
    if (state === 'live' || state === 'fallback') this.renderRadioStrip(true);
  }

  /** Strip under the station name: bulletin + listeners' greetings on air, status text otherwise. */
  private renderRadioStrip(restart: boolean): void {
    const status = this.radioStatus;
    if (!status) return;
    const onAir = status.state === 'live' || status.state === 'fallback';

    let strip = 'RADIO OFF';
    if (status.state === 'connecting') {
      strip = 'ŁĄCZENIE...';
    } else if (onAir) {
      // Each station starts at a different greeting so switching presets reads differently
      const start = (status.preset * 5) % LISTENER_GREETINGS.length;
      const items = [...LISTENER_GREETINGS.slice(start), ...LISTENER_GREETINGS.slice(0, start)];
      // The latest bulletin leads the loop until a newer one replaces it
      if (this.radioBulletin) items.unshift(`POGODA DLA KIEROWCÓW: ${this.radioBulletin}`);
      if (status.state === 'fallback') items.unshift('BRAK SYGNAŁU');
      strip = items.join('  •••  ');
    }

    const el = this.radioTrackEl;
    if (el.textContent !== strip) {
      el.textContent = strip;
      // Constant reading speed whatever the length of the strip
      el.style.animationDuration = `${Math.max(8, strip.length * 0.17)}s`;
    }
    this.radioBannerEl.classList.toggle('scrolling', onAir);
    if (restart) {
      // Start the scroll over so the bulletin enters from the right straight away
      el.style.animationName = 'none';
      void el.offsetWidth;
      el.style.animationName = '';
    }
  }

  /** Plays the arrival title card once; it fades itself in and out (see .hud-welcome). */
  public showWelcome(): void {
    const el = document.getElementById('hud-welcome');
    if (!el) return;

    // Split the lettering into single glyphs: they arrive one by one (see hw-in-*) and the exit
    // scatters them like dust on the wind, each on its own heading, spin and delay (hw-scatter).
    for (const line of el.querySelectorAll<HTMLElement>('.vv-vice, .vv-village, .hw-place')) {
      const text = line.textContent ?? '';
      line.textContent = '';
      line.classList.add('is-split');
      [...text].forEach((ch, i) => {
        const span = document.createElement('span');
        span.className = 'hw-ch';
        span.textContent = ch;
        const angle = -Math.PI / 2 + (Math.random() - 0.5) * 2.4; // mostly upwards
        const reach = 0.9 + Math.random() * 1.5;
        span.style.setProperty('--dx', `${(Math.cos(angle) * reach + 0.5).toFixed(2)}em`);
        span.style.setProperty('--dy', `${(Math.sin(angle) * reach).toFixed(2)}em`);
        span.style.setProperty('--rot', `${((Math.random() - 0.5) * 70).toFixed(0)}deg`);
        span.style.setProperty('--i', String(i));
        span.style.setProperty('--d', `${(i * 0.045 + Math.random() * 0.22).toFixed(2)}s`);
        line.append(span);
      });
    }
    el.classList.remove('hidden');
    el.addEventListener('animationend', (e) => {
      if (e.target === el) el.classList.add('hidden');
    });
  }

  public showToast(msg: string, durationMs = 2400): void {
    this.toastEl.textContent = msg;
    this.toastEl.classList.remove('hidden');
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.add('hidden');
    }, durationMs);
  }

  public update(
    car: CarState,
    timeOfDayHours: number,
    headlightsOn: boolean
  ): void {
    // getLocationName scans every road segment in the basin, so only ask it again once the
    // car has actually moved (street names never change inside a metre of travel).
    const lx = car.position.x;
    const lz = car.position.z;
    if (Math.abs(lx - this.lastLocX) + Math.abs(lz - this.lastLocZ) > 1) {
      this.lastLocX = lx;
      this.lastLocZ = lz;
      this.lastLocName = getLocationName(lx, lz);
    }
    if (this.streetEl.textContent !== this.lastLocName) this.streetEl.textContent = this.lastLocName;

    // Format HH:MM clock
    const hours = Math.floor(timeOfDayHours) % 24;
    const mins = Math.floor((timeOfDayHours - Math.floor(timeOfDayHours)) * 60);
    const clockText = `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
    if (clockText !== this.lastClockText) {
      this.lastClockText = clockText;
      this.timeEl.textContent = clockText;
    }

    // Speed & Gear (DOM writes only when the value really changed)
    const speedText = String(car.speedKmh);
    if (speedText !== this.lastSpeedText) {
      this.lastSpeedText = speedText;
      this.speedEl.textContent = speedText;
    }
    if (this.gearEl.textContent !== car.gear) this.gearEl.textContent = car.gear;
    if (this.vehicleMode === 'car') {
      this.gauge.update(car.speedKmh, car.gear, headlightsOn);
    }
    this.updateRevBar(car);

    // Drift indicator
    this.driftEl.classList.toggle('hidden', !car.isDrifting);

    this.drawRadar(car);
    if (this.mapOpen) this.drawFullMap(car);
  }

  /**
   * Paints the static street map, north-up and centred on (cx, cz), over a w x h pixel target.
   * k = target pixels per world metre, lp = target pixels per CSS pixel (line weights).
   * Shared by the minimap's cached window and the full-size map.
   */
  private paintMap(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    cx: number,
    cz: number,
    k: number,
    lp: number,
    labels: boolean
  ): void {
    const halfX = w / 2 / k; // half the window, in metres
    const halfZ = h / 2 / k;
    const u = lp / k; // one CSS pixel, in metres

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = MAP.land;
    ctx.fillRect(0, 0, w, h);
    ctx.setTransform(k, 0, 0, k, w / 2 - cx * k, h / 2 - cz * k);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const near = (x: number, z: number, pad: number) =>
      Math.abs(x - cx) < halfX + pad && Math.abs(z - cz) < halfZ + pad;
    const segNear = (x1: number, z1: number, x2: number, z2: number) =>
      Math.max(x1, x2) > cx - halfX - 20 &&
      Math.min(x1, x2) < cx + halfX + 20 &&
      Math.max(z1, z2) > cz - halfZ - 20 &&
      Math.min(z1, z2) < cz + halfZ + 20;
    /** Adds the visible segments of a polyline to the current path. */
    const trace = (pts: Array<[number, number]>) => {
      for (let i = 0; i < pts.length - 1; i++) {
        const [x1, z1] = pts[i];
        const [x2, z2] = pts[i + 1];
        if (!segNear(x1, z1, x2, z2)) continue;
        ctx.moveTo(x1, z1);
        ctx.lineTo(x2, z2);
      }
    };

    // Water: Jezioro Żywieckie and the rivers feeding it
    ctx.fillStyle = MAP.water;
    if (LAKE_POLYGON.length >= 3) {
      ctx.beginPath();
      LAKE_POLYGON.forEach(([lx, lz], i) => (i === 0 ? ctx.moveTo(lx, lz) : ctx.lineTo(lx, lz)));
      ctx.closePath();
      ctx.fill();
    } else if (SHORELINE.length >= 2) {
      const firstZ = Math.min(-1300, SHORELINE[0][1]);
      const lastZ = Math.max(1300, SHORELINE[SHORELINE.length - 1][1]);
      ctx.beginPath();
      ctx.moveTo(SHORELINE[0][0], firstZ);
      for (const [sx, sz] of SHORELINE) ctx.lineTo(sx, sz);
      ctx.lineTo(SHORELINE[SHORELINE.length - 1][0], lastZ);
      ctx.lineTo(1400, lastZ);
      ctx.lineTo(1400, firstZ);
      ctx.closePath();
      ctx.fill();
    }
    // Jezioro Międzybrodzkie, below Zapora w Tresnej along the road to Przełęcz Przegibek
    if (LOWER_LAKE_POLYGON.length >= 3) {
      ctx.beginPath();
      LOWER_LAKE_POLYGON.forEach(([lx, lz], i) => (i === 0 ? ctx.moveTo(lx, lz) : ctx.lineTo(lx, lz)));
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = MAP.water;
    for (const river of BASIN_RIVERS) {
      ctx.lineWidth = Math.max(2.2 * u, river.width * 0.9);
      ctx.beginPath();
      trace(river.points);
      ctx.stroke();
    }

    // Pier
    ctx.fillStyle = MAP.pier;
    ctx.fillRect(
      HALNY_PIER.xStart,
      HALNY_PIER.z - HALNY_PIER.halfWidth,
      HALNY_PIER.xEnd - HALNY_PIER.xStart,
      Math.max(3 * u, HALNY_PIER.halfWidth * 2)
    );

    // Paved plac in front of T-REX & OSP Zarzecze
    ctx.fillStyle = '#e2e5ea';
    ctx.strokeStyle = MAP.streetEdge;
    ctx.lineWidth = 1.2 * u;
    ctx.beginPath();
    DINO_OSP_PLAZA.polygon.forEach(([px, pz], i) => (i === 0 ? ctx.moveTo(px, pz) : ctx.lineTo(px, pz)));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Football pitch off ul. Sportowa
    if (near(FOOTBALL_PITCH.cx, FOOTBALL_PITCH.cz, 80)) {
      ctx.save();
      ctx.translate(FOOTBALL_PITCH.cx, FOOTBALL_PITCH.cz);
      ctx.rotate(-FOOTBALL_PITCH.rot);
      ctx.fillStyle = '#a7d796';
      ctx.fillRect(-FOOTBALL_PITCH.halfL, -FOOTBALL_PITCH.halfW, FOOTBALL_PITCH.halfL * 2, FOOTBALL_PITCH.halfW * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = Math.max(1.1 * u, 0.9);
      const fl = FOOTBALL_PITCH.fieldLength;
      const fw = FOOTBALL_PITCH.fieldWidth;
      ctx.strokeRect(-fl / 2, -fw / 2, fl, fw);
      ctx.beginPath();
      ctx.moveTo(0, -fw / 2);
      ctx.lineTo(0, fw / 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 9.15, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Building footprints (Zarzecze core + lazy-loaded outer basin)
    ctx.fillStyle = MAP.building;
    const drawFootprint = (x: number, z: number, bw: number, bd: number, rot: number) => {
      if (!near(x, z, 30)) return;
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      const hw = bw / 2;
      const hd = bd / 2;
      ctx.beginPath();
      ctx.moveTo(x + hw * c + hd * s, z - hw * s + hd * c);
      ctx.lineTo(x - hw * c + hd * s, z + hw * s + hd * c);
      ctx.lineTo(x - hw * c - hd * s, z + hw * s - hd * c);
      ctx.lineTo(x + hw * c - hd * s, z - hw * s - hd * c);
      ctx.closePath();
      ctx.fill();
    };
    for (const b of OSM_BUILDINGS) {
      drawFootprint(b.x, b.z, b.w, b.d, b.rot);
    }
    if (k / lp > 0.1) {
      for (const [bx, bz, bw, bd, brot] of this.outerBuildings) {
        drawFootprint(bx, bz, bw, bd, brot);
      }
    }

    // Railway: thin grey line with white ticks
    if (OSM_RAILWAYS.length > 0) {
      ctx.lineCap = 'butt';
      ctx.beginPath();
      for (const rail of OSM_RAILWAYS) trace(rail.points);
      ctx.strokeStyle = MAP.rail;
      ctx.lineWidth = 2.4 * u;
      ctx.stroke();
      ctx.strokeStyle = MAP.land;
      ctx.lineWidth = 1.2 * u;
      ctx.setLineDash([12, 12]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineCap = 'round';
    }

    // Roads: one path per class, a casing pass under a fill pass. Local streets are white,
    // main roads yellow, as on a street map.
    const minW = 3.2 * u;
    const casing = 1.6 * u;
    const strokeRoads = (addPath: () => void, width: number, fill: string, edge: string) => {
      ctx.beginPath();
      addPath();
      ctx.strokeStyle = edge;
      ctx.lineWidth = width + casing;
      ctx.stroke();
      ctx.strokeStyle = fill;
      ctx.lineWidth = width;
      ctx.stroke();
    };
    const roadsOf = (main: boolean) => () => {
      for (const r of ROADS) {
        if (r.isMain !== main || !segNear(r.x1, r.z1, r.x2, r.z2)) continue;
        ctx.moveTo(r.x1, r.z1);
        ctx.lineTo(r.x2, r.z2);
      }
    };
    strokeRoads(
      () => {
        for (const r of RADAR_LOCAL_ROADS) trace(r.points);
        roadsOf(false)();
      },
      Math.max(minW, 6),
      MAP.street,
      MAP.streetEdge
    );
    strokeRoads(
      () => {
        for (const r of RADAR_LOOP_ROADS) trace(r.points);
      },
      Math.max(minW * 1.25, 9),
      MAP.mainRoad,
      MAP.mainRoadEdge
    );
    strokeRoads(roadsOf(true), Math.max(minW * 1.25, 9), MAP.mainRoad, MAP.mainRoadEdge);

    // Landmarks as small white-rimmed pins
    for (const lm of LANDMARKS) {
      if (!near(lm.x, lm.z, 20)) continue;
      ctx.beginPath();
      ctx.arc(lm.x, lm.z, 3.6 * u, 0, Math.PI * 2);
      ctx.fillStyle = lm.color;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.4 * u;
      ctx.stroke();
    }

    if (!labels) return;

    // Labels are set in screen pixels, upright, with a white halo
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const sx = (x: number) => w / 2 + (x - cx) * k;
    const sz = (z: number) => h / 2 + (z - cz) * k;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const halo = (text: string, x: number, y: number, colour: string) => {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = 3.2 * lp;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = colour;
      ctx.fillText(text, x, y);
    };

    // Street names: once per street, along its longest visible stretch
    if (k / lp > 0.45) {
      ctx.font = `500 ${11 * lp}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      const best = new Map<string, { x: number; z: number; ang: number; len: number }>();
      const collectLabel = (name: string, points: Array<[number, number]>) => {
        if (!name || name.length < 3 || name === 'Droga lokalna' || name === 'Droga wokół jeziora') return;
        for (let i = 0; i < points.length - 1; i++) {
          const [x1, z1] = points[i];
          const [x2, z2] = points[i + 1];
          const mx = (x1 + x2) / 2;
          const mz = (z1 + z2) / 2;
          if (!near(mx, mz, -30 / k)) continue;
          const len = Math.hypot(x2 - x1, z2 - z1);
          const prev = best.get(name);
          if (!prev || len > prev.len) best.set(name, { x: mx, z: mz, ang: Math.atan2(z2 - z1, x2 - x1), len });
        }
      };
      for (const road of OSM_POLYLINES) collectLabel(road.name, road.points);
      for (const road of RADAR_LOOP_ROADS) collectLabel(road.name, road.points);
      for (const road of RADAR_LOCAL_ROADS) collectLabel(road.name, road.points);
      for (const [name, at] of best) {
        if (at.len * k < ctx.measureText(name).width * 0.9) continue; // would overhang its street
        let ang = at.ang;
        if (ang > Math.PI / 2) ang -= Math.PI;
        if (ang < -Math.PI / 2) ang += Math.PI;
        ctx.save();
        ctx.translate(sx(at.x), sz(at.z));
        ctx.rotate(ang);
        halo(name, 0, 0, '#5f6368');
        ctx.restore();
      }
    }

    // Landmark names beside their pins
    ctx.font = `600 ${12 * lp}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.textAlign = 'left';
    for (const lm of LANDMARKS) {
      if (!near(lm.x, lm.z, 0)) continue;
      halo(lm.name, sx(lm.x) + 8 * lp, sz(lm.z), '#3c4043');
    }
  }

  /** The minimap's window is the expensive part: repainted only when the player nears its edge. */
  private renderMapCache(cx: number, cz: number): void {
    const size = this.mapCache.width;
    this.paintMap(this.mapCacheCtx, size, size, cx, cz, RADAR_SCALE * this.radarDpr, this.radarDpr, false);
    this.cacheX = cx;
    this.cacheZ = cz;
  }

  /** Blue "you are here" dot with a view cone, drawn at the origin of the current transform. */
  private drawPlayerDot(ctx: CanvasRenderingContext2D, facing: number): void {
    ctx.save();
    ctx.rotate(facing);
    const cone = ctx.createRadialGradient(0, 0, 4, 0, 0, 44);
    cone.addColorStop(0, 'rgba(66, 133, 244, 0.42)');
    cone.addColorStop(1, 'rgba(66, 133, 244, 0)');
    ctx.fillStyle = cone;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 44, -Math.PI / 2 - 0.5, -Math.PI / 2 + 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(66, 133, 244, 0.16)';
    ctx.beginPath();
    ctx.arc(0, 0, 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
    ctx.shadowBlur = 4;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(0, 0, 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#4285f4';
    ctx.beginPath();
    ctx.arc(0, 0, 5.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ---- full-size map ---------------------------------------------------------

  /** Builds the full-size map dialog (opened by clicking the minimap or pressing M). */
  private buildFullMap(): void {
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
        </div>
        <button class="map-btn map-close" type="button" aria-label="Zamknij mapę" title="Zamknij (Esc)">✕</button>
        <div class="map-zoom">
          <button class="map-btn" type="button" data-zoom="1.5" aria-label="Przybliż">+</button>
          <button class="map-btn" type="button" data-zoom="0.6667" aria-label="Oddal">−</button>
        </div>
        <button class="map-btn map-locate" type="button" aria-label="Moja pozycja" title="Moja pozycja">
          <span class="map-locate-icon"></span>
        </button>
        <div class="map-hint">Podwójne kliknięcie: przeskocz tutaj</div>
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
        <div class="map-scale"><span class="map-scale-bar"></span><span class="map-scale-text"></span></div>
      </div>`;
    document.body.appendChild(modal);
    this.mapModal = modal;
    this.mapCanvas = modal.querySelector('.map-canvas') as HTMLCanvasElement;
    this.mapCtx = this.mapCanvas.getContext('2d', { alpha: false })!;
    this.mapPlaceEl = modal.querySelector('.map-place-name') as HTMLElement;
    this.mapScaleBar = modal.querySelector('.map-scale-bar') as HTMLElement;
    this.mapScaleText = modal.querySelector('.map-scale-text') as HTMLElement;
    this.mapHintEl = modal.querySelector('.map-hint') as HTMLElement;
    this.mapConfirmEl = modal.querySelector('.map-teleport-confirm') as HTMLElement;
    this.mapConfirmTitleEl = modal.querySelector('.map-teleport-title') as HTMLElement;
    this.mapConfirmSubEl = modal.querySelector('.map-teleport-sub') as HTMLElement;
    const locateBtn = modal.querySelector('.map-locate') as HTMLElement;

    const clearTeleport = () => {
      if (!this.teleportTarget) return;
      this.teleportTarget = null;
      this.mapConfirmEl.classList.add('hidden');
      this.mapHintEl.classList.remove('hidden');
      this.mapDirty = true;
    };
    const confirmTeleport = () => {
      if (!this.teleportTarget) return;
      const { x, z } = this.teleportTarget;
      clearTeleport();
      this.setMapOpen(false);
      this.onTeleportCar?.(x, z);
    };
    modal.querySelector('[data-tp="cancel"]')!.addEventListener('click', clearTeleport);
    modal.querySelector('[data-tp="confirm"]')!.addEventListener('click', confirmTeleport);

    const radarWrap = this.radarCanvas.parentElement!;
    radarWrap.title = 'Otwórz mapę (M)';
    radarWrap.addEventListener('click', () => this.setMapOpen(true));
    // On touch screens the minimap is hidden behind this icon; it opens the same dialog
    const mapOpenBtn = document.getElementById('map-open-btn') as HTMLButtonElement | null;
    mapOpenBtn?.addEventListener('click', () => {
      this.setMapOpen(true);
      mapOpenBtn.blur(); // keep Space / Enter for driving, not for re-pressing the button
    });
    modal.querySelector('.map-close')!.addEventListener('click', () => this.setMapOpen(false));
    modal.addEventListener('click', (e) => {
      if (e.target === modal) this.setMapOpen(false);
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') {
        if (this.mapOpen && this.teleportTarget) clearTeleport();
        else this.setMapOpen(false);
      } else if (e.code === 'Enter' && this.mapOpen && this.teleportTarget) {
        e.preventDefault();
        confirmTeleport();
      } else if (e.code === 'KeyM' && !e.repeat && !this.hudEl.classList.contains('hidden') && !this.hudEl.classList.contains('intro-active')) {
        this.setMapOpen(!this.mapOpen);
      }
    });

    const zoomAt = (factor: number, px?: number, py?: number) => {
      const rect = this.mapCanvas.getBoundingClientRect();
      const next = Math.min(4, Math.max(0.06, this.mapZoom * factor));
      // Zooming with the wheel keeps the world point under the cursor where it is
      if (px !== undefined && py !== undefined) {
        const ox = px - rect.width / 2;
        const oy = py - rect.height / 2;
        this.mapCx += ox / this.mapZoom - ox / next;
        this.mapCz += oy / this.mapZoom - oy / next;
        this.mapFollow = false;
      }
      this.mapZoom = next;
      this.mapZoomedAt = performance.now();
      this.sheetStale = true;
      this.mapDirty = true;
    };
    modal.querySelectorAll<HTMLElement>('[data-zoom]').forEach((btn) =>
      btn.addEventListener('click', () => zoomAt(Number(btn.dataset.zoom)))
    );
    this.mapCanvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = this.mapCanvas.getBoundingClientRect();
        zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - rect.left, e.clientY - rect.top);
      },
      { passive: false }
    );
    locateBtn.addEventListener('click', () => {
      this.mapFollow = true;
      this.mapDirty = true;
    });

    // Drag to pan
    let drag: { id: number; x: number; y: number; dist: number } | null = null;
    let lastDragDist = 0;
    this.mapCanvas.addEventListener('pointerdown', (e) => {
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, dist: 0 };
      this.mapCanvas.setPointerCapture(e.pointerId);
      this.mapCanvas.classList.add('dragging');
    });
    this.mapCanvas.addEventListener('pointermove', (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      drag.dist += Math.hypot(dx, dy);
      this.mapCx -= dx / this.mapZoom;
      this.mapCz -= dy / this.mapZoom;
      drag.x = e.clientX;
      drag.y = e.clientY;
      this.mapFollow = false;
      this.mapDirty = true;
    });
    const endDrag = () => {
      if (drag) lastDragDist = drag.dist;
      drag = null;
      this.mapCanvas.classList.remove('dragging');
    };
    this.mapCanvas.addEventListener('pointerup', endDrag);
    this.mapCanvas.addEventListener('pointercancel', endDrag);

    const selectTeleportPoint = (rawX: number, rawZ: number, label?: string, panTo = false) => {
      const clamped = clampToPlayableArea(rawX, rawZ, { x: rawX, z: rawZ }, 14);
      if (isPointInLake(clamped.x, clamped.z)) {
        this.showToast('Nie można przeskoczyć na wodę', 2000);
        return;
      }
      const road = findNearestRoadPoint(clamped.x, clamped.z);
      this.teleportTarget = { x: road.x, z: road.z };
      if (panTo) {
        this.mapCx = road.x;
        this.mapCz = road.z;
        this.mapFollow = false;
      }
      const dist = Number.isFinite(this.mapCarX)
        ? Math.hypot(road.x - this.mapCarX, road.z - this.mapCarZ)
        : 0;
      const distText = dist >= 1000 ? `${(dist / 1000).toFixed(1)} km` : `${Math.round(dist)} m`;
      const locName = getLocationName(road.x, road.z);
      this.mapConfirmTitleEl.textContent =
        label ??
        (road.name && !locName.includes(road.name) && road.name !== 'Droga lokalna'
          ? `${road.name} • ${locName}`
          : locName);
      this.mapConfirmSubEl.textContent = `Odległość: ${distText}`;
      this.mapConfirmEl.classList.remove('hidden');
      this.mapHintEl.classList.add('hidden');
      this.mapDirty = true;
    };

    const shortcuts: Record<string, { x: number; z: number; label: string }> = {
      osp: { x: -235, z: 247, label: 'OSP Zarzecze' },
      pitch: { x: -418, z: 686, label: 'Boisko • ul. Sportowa' },
      przegibek: { x: 1335, z: -7569, label: 'Passo di Przegibek • start (ul. Bielska)' },
    };
    modal.querySelectorAll<HTMLElement>('[data-loc]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const s = shortcuts[btn.dataset.loc ?? ''];
        if (s) selectTeleportPoint(s.x, s.z, s.label, true);
      })
    );

    // Double-click to snap a target pin to the nearest road and ask for confirmation
    this.mapCanvas.addEventListener('dblclick', (e) => {
      if (lastDragDist > 6) return;
      const rect = this.mapCanvas.getBoundingClientRect();
      const rawX = this.mapCx + (e.clientX - rect.left - rect.width / 2) / this.mapZoom;
      const rawZ = this.mapCz + (e.clientY - rect.top - rect.height / 2) / this.mapZoom;
      selectTeleportPoint(rawX, rawZ);
    });

    // The card is sized by CSS from the viewport; keep the canvas backing store in step
    new ResizeObserver(() => {
      const rect = this.mapCanvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width * this.radarDpr));
      const h = Math.max(1, Math.round(rect.height * this.radarDpr));
      if (w !== this.mapCanvas.width || h !== this.mapCanvas.height) {
        this.mapCanvas.width = w;
        this.mapCanvas.height = h;
        this.sheetK = 0; // repaint the sheet for the new size
        this.mapDirty = true;
      }
    }).observe(this.mapCanvas);
  }

  private setMapOpen(open: boolean): void {
    if (open === this.mapOpen) return;
    this.mapOpen = open;
    this.mapModal.classList.toggle('hidden', !open);
    if (open) {
      this.mapFollow = true;
      this.mapZoom = 0.45;
      this.mapDirty = true;
    } else {
      this.teleportTarget = null;
      this.mapConfirmEl.classList.add('hidden');
      this.mapHintEl.classList.remove('hidden');
    }
  }

  /**
   * Draws the open full-size map. As in a tiled web map, the vector map is painted into an
   * offscreen sheet larger than the view, and panning only slides that sheet (one image copy
   * per frame). The sheet is repainted when the view reaches its edge; while zooming, the old
   * sheet is stretched for instant feedback and repainted sharp once the zoom settles.
   */
  private drawFullMap(car: CarState): void {
    const x = car.position.x;
    const z = car.position.z;
    const moved =
      Math.abs(x - this.mapCarX) > 0.2 ||
      Math.abs(z - this.mapCarZ) > 0.2 ||
      Math.abs(car.heading - this.mapCarHeading) > 0.01;
    const now = performance.now();
    const settle = this.sheetStale && now - this.mapZoomedAt > 140;
    if (!this.mapDirty && !moved && !settle) return;
    this.mapDirty = false;
    this.mapCarX = x;
    this.mapCarZ = z;
    this.mapCarHeading = car.heading;
    if (this.mapFollow) {
      this.mapCx = x;
      this.mapCz = z;
    }

    const ctx = this.mapCtx;
    const dpr = this.radarDpr;
    const w = this.mapCanvas.width;
    const h = this.mapCanvas.height;
    const k = this.mapZoom * dpr;

    // Does the sheet still cover the view, at the right zoom?
    const sheet = this.mapSheet;
    const covers =
      this.sheetK > 0 &&
      Math.abs(this.mapCx - this.sheetCx) * this.sheetK + (w / 2) * (this.sheetK / k) <= sheet.width / 2 &&
      Math.abs(this.mapCz - this.sheetCz) * this.sheetK + (h / 2) * (this.sheetK / k) <= sheet.height / 2;
    const zoomChanged = Math.abs(this.sheetK - k) > 1e-6;
    if (zoomChanged && !this.sheetStale) {
      this.sheetStale = true;
      this.mapZoomedAt = now;
    }
    // Mid-zoom the view can outgrow the sheet on every wheel tick: repaint at most ~8x a second
    const midZoom = zoomChanged && now - this.mapZoomedAt <= 140;
    const repaint = midZoom ? !covers && now - this.sheetPaintedAt > 120 : !covers || zoomChanged || settle;
    if (repaint) {
      this.sheetPaintedAt = now;
      const sw = Math.round(w * 1.5);
      const sh = Math.round(h * 1.5);
      if (sheet.width !== sw || sheet.height !== sh) {
        sheet.width = sw;
        sheet.height = sh;
      }
      this.paintMap(this.mapSheetCtx, sw, sh, this.mapCx, this.mapCz, k, dpr, true);
      this.sheetCx = this.mapCx;
      this.sheetCz = this.mapCz;
      this.sheetK = k;
      this.sheetStale = false;
    }

    // Slide (and, mid-zoom, stretch) the sheet into place
    const r = k / this.sheetK;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (r !== 1) {
      ctx.fillStyle = MAP.land;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(
      sheet,
      w / 2 - (sheet.width / 2 + (this.mapCx - this.sheetCx) * this.sheetK) * r,
      h / 2 - (sheet.height / 2 + (this.mapCz - this.sheetCz) * this.sheetK) * r,
      sheet.width * r,
      sheet.height * r
    );

    // Pending teleport route line & destination pin
    if (this.teleportTarget) {
      const px = w / 2 + (x - this.mapCx) * k;
      const pz = h / 2 + (z - this.mapCz) * k;
      const tx = w / 2 + (this.teleportTarget.x - this.mapCx) * k;
      const tz = h / 2 + (this.teleportTarget.z - this.mapCz) * k;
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

    ctx.setTransform(dpr, 0, 0, dpr, w / 2 + (x - this.mapCx) * k, h / 2 + (z - this.mapCz) * k);
    this.drawPlayerDot(ctx, -car.heading); // north-up map: the cone shows which way you face
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    this.mapPlaceEl.textContent = getLocationName(x, z);
    // Scale bar: a round distance close to 90 px wide
    const target = 90 / this.mapZoom;
    const pow = Math.pow(10, Math.floor(Math.log10(target)));
    const metres = [1, 2, 5, 10].map((m) => m * pow).filter((m) => m <= target).pop() ?? pow;
    this.mapScaleBar.style.width = `${(metres * this.mapZoom).toFixed(1)}px`;
    this.mapScaleText.textContent = metres >= 1000 ? `${metres / 1000} km` : `${metres} m`;
  }

  /**
   * Street-map style minimap, heading-up, showing only the player. The map itself is painted
   * once into an offscreen window and reused: a frame costs one image blit, and frames where
   * the vehicle has not moved cost nothing. On touch screens the tile is just a map button
   * (see mobile.css), so nothing is painted at all and the canvas keeps its last render.
   */
  private drawRadar(car: CarState): void {
    if (document.documentElement.classList.contains('touch-ui')) return;
    const x = car.position.x;
    const z = car.position.z;
    const heading = car.heading;
    if (
      Math.abs(x - this.lastRadarX) < 0.15 &&
      Math.abs(z - this.lastRadarZ) < 0.15 &&
      Math.abs(heading - this.lastRadarHeading) < 0.002
    ) {
      return;
    }
    this.lastRadarX = x;
    this.lastRadarZ = z;
    this.lastRadarHeading = heading;

    // Repaint the cached window only when the view would reach past its edge
    const reach = (CACHE_SIZE / 2 - RADAR_VIEW_RADIUS) / RADAR_SCALE;
    if (!(Math.abs(x - this.cacheX) < reach && Math.abs(z - this.cacheZ) < reach)) {
      this.renderMapCache(x, z);
    }

    const ctx = this.radarCtx;
    const dpr = this.radarDpr;
    const c = RADAR_SIZE / 2;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.save();
    ctx.translate(c, c);
    ctx.rotate(heading);
    ctx.drawImage(
      this.mapCache,
      (this.cacheX - x) * RADAR_SCALE - CACHE_SIZE / 2,
      (this.cacheZ - z) * RADAR_SCALE - CACHE_SIZE / 2,
      CACHE_SIZE,
      CACHE_SIZE
    );
    ctx.restore();

    // "You are here": heading-up, so the view cone always points up
    ctx.save();
    ctx.translate(c, c);
    this.drawPlayerDot(ctx, 0);
    ctx.restore();

    // Compass needle keeps pointing at true north as the map turns
    this.compassEl.style.transform = `rotate(${heading.toFixed(3)}rad)`;
  }
}
