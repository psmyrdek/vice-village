import { assetUrl } from '../assetUrl';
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
  VENUES,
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
  getStreamedRoadsRevision,
  getTerrainHeight,
  isPointInLake,
} from '../world/mapData';
import { climbStart, corridorById } from '../world/corridors';
import { UPPER_RESERVOIR_POLYGON } from '../world/upperReservoir';
import { SCHOOL, drawSchoolGroundOnMap } from '../world/schoolGround';
import type { PlayerLocation, StreetLocator } from '../world/StreetLocator';
import { streetNameForms } from '../world/streetNames';
import { PlateNameFitter } from './plateNameFit';
import { drawMoverIcon, moverCss, moverIconSvg, type MoverKind } from './moverIcons';
import { MEDAL_CSS } from './RunsHud';
import { formatRunTime, type Medal } from '../world/Runs';
import { MTB_TRAILS } from '../world/mtbTrails';

// Minimap geometry, in CSS pixels
/** Touch rev bar: segments (matches --segments in mobile.css) and the bikes' full-bar speed. */
const REV_STEPS = 32;
const ROAD_BIKE_BAR_KMH = 40; // a flat-out sprint (~34 km/h) sits in the red, a descent fills it
const MTB_BAR_KMH = 30; // sprint ~25 km/h
/** Minimap tile, CSS px: the desktop square and the smaller tile on touch screens. */
const RADAR_SIZE = 240;
const RADAR_SIZE_TOUCH = 132;
/** Minimap zoom (CSS px per metre) per mover: closer on foot, wide on the lake. */
const RADAR_SCALE: Record<HudVehicleMode, number> = { foot: 0.62, roadbike: 0.46, mtb: 0.46, car: 0.34, boat: 0.17 };
const CACHE_SIZE = 640;
/** Street names on the minimap at most (desktop, touch). */
const RADAR_LABELS = 6;
const RADAR_LABELS_TOUCH = 3;

/** Street-map palette. */
const MAP = {
  land: '#e7ebe0',
  water: '#8fc4ef',
  shore: '#5b9bd5',
  building: '#d2d2c8',
  pier: '#c9b79a',
  street: '#ffffff',
  streetEdge: '#a3abb5',
  mainRoad: '#fdd87a',
  mainRoadEdge: '#d9a22c',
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

/** A place to discover as the maps draw it (see src/world/Discoveries.ts). */
export interface HudDiscoveryMark {
  id: string;
  name: string;
  x: number;
  z: number;
  radius: number;
  /** LANDMARKS id of the map pin that already names this place, or null. */
  landmark: string | null;
  found: boolean;
}

/** The nearest place still to find, relative to where the camera looks. */
export interface HudDiscoveryTarget {
  id: string;
  name: string;
  /** Metres to the edge of the place. */
  distance: number;
  /** Screen-relative direction: 0 = straight ahead, positive = to the left (radians). */
  relAngle: number;
}

const DISCOVERY_GOLD = '#f5b700';

/** A run's start gate as the maps draw it (see src/world/Runs.ts); only open gates are passed. */
export interface HudRunMark {
  id: string;
  x: number;
  z: number;
  mover: MoverKind;
  best: number | null;
  medal: Medal | null;
}

/** A vehicle standing somewhere that the player can get into (main.ts lists them in `drivables`). */
export interface HudVehicleMark {
  id: string;
  kind: MoverKind;
  x: number;
  z: number;
}

/** The finish of the run being timed. */
export interface HudRunFinish {
  x: number;
  z: number;
  radius: number;
  mover: MoverKind;
}

/** A run's route as the maps draw it (see RunRoute in src/world/Runs.ts). */
export interface HudRunRoute {
  id: string;
  xs: Float32Array;
  zs: Float32Array;
  /** Arc length at each point (m). */
  cum: Float32Array;
  mover: MoverKind;
}

/** "420 m" below a kilometre (in steps of 10 m), "3.4 km" above. */
function formatDistance(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.max(10, Math.round(m / 10) * 10)} m`;
}

export class HudManager {
  private hudEl = document.getElementById('hud')!;
  private placeEl = document.getElementById('hud-place')!;
  private streetPrefixEl = document.getElementById('hud-street-prefix')!;
  private streetEl = document.getElementById('hud-street')!;
  private streetFit = new PlateNameFitter(this.streetEl);
  private placeDetailEl = document.getElementById('hud-place-detail')!;
  private timeEl = document.getElementById('hud-time')!;
  private speedEl = document.getElementById('hud-speed')!;
  private gearEl = document.getElementById('hud-gear')!;
  private vehicleNameEl = document.getElementById('hud-vehicle-name')!;
  private plateEl = document.getElementById('hud-plate')!;
  private promptEl = document.getElementById('hud-prompt')!;
  private promptText = '';
  private cockpitHidden = false;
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
  private readonly radarDpr = Math.min(window.devicePixelRatio || 1, 2);
  private radarSize = RADAR_SIZE;
  private radarScale = RADAR_SCALE.car;
  private cacheScale = 0;
  private lastRadarDraw = 0;
  // Street names and the highlighted road around the player, refreshed every ~15 m
  private radarLabels: Array<{ text: string; x: number; z: number }> = [];
  private radarPieces: number[] = [];
  private radarLabelsX = NaN;
  private radarLabelsZ = NaN;
  private radarLabelsKey = '';
  private radarLabelsRevision = -1;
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
  private mapConfirmEl!: HTMLElement;
  private mapConfirmTitleEl!: HTMLElement;
  private mapConfirmSubEl!: HTMLElement;
  private mapOpen = false;
  private teleportTarget: { x: number; z: number; mtb?: string } | null = null;
  private mapFollow = true;
  private mapZoom = 0.45; // CSS pixels per world metre
  private mapCx = 0;
  private mapCz = 0;
  private mapDirty = false;
  // Last HUD text values, so the DOM is only touched when something actually changed
  private location: PlayerLocation | null = null;
  private lastPlaceKey = '';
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
  // Odkrycia: progress chip, discovery card and the markers on both maps
  private discoveryChipEl = document.getElementById('hud-discovery')!;
  private dcFoundEl = document.getElementById('dc-found')!;
  private dcTotalEl = document.getElementById('dc-total')!;
  private dcTargetEl = document.getElementById('dc-target')!;
  private dcArrowEl = document.getElementById('dc-arrow')!;
  private dcNameEl = document.getElementById('dc-name')!;
  private dcDistEl = document.getElementById('dc-dist')!;
  private dCardEl = document.getElementById('hud-discovery-card')!;
  private dCardNameEl = document.getElementById('dcard-name')!;
  private dCardProgressEl = document.getElementById('dcard-progress')!;
  private dCardTimer: number | null = null;
  private mapDiscoveriesEl!: HTMLElement;
  private discoveryMarks: readonly HudDiscoveryMark[] = [];
  private loopTarget?: { x: number; z: number; radius: number };
  public setLoopTarget(p: typeof this.loopTarget): void {
    if (this.loopTarget !== p) this.mapDirty = true;
    this.loopTarget = p;
  }
  private discoveryTargetId: string | null = null;
  private readonly discoveryLandmarkPin = new Map<string, { x: number; z: number } | null>();
  private lastTargetName = '';
  private lastTargetDist = '';
  private lastTargetAngle = NaN;
  // Odcinki: open start gates and the finish of the run being timed, on both maps
  private runMarks: readonly HudRunMark[] = [];
  private runFinish: HudRunFinish | null = null;
  /** Vehicles the player can get into, where they stand now. */
  private vehicleMarks: HudVehicleMark[] = [];
  /** Every route (faint on the full map), and the one being run or previewed with its progress. */
  private runRoutes: readonly HudRunRoute[] = [];
  private activeRoute: HudRunRoute | null = null;
  private activeProgress = 0;
  private activeCp: { x: number; z: number } | null = null;

  /** Mouse clicks on the head unit: a preset 1-6 or the power button. */
  public onRadioButton?: (button: number | 'power') => void;
  /** Confirmed teleport destination from double-clicking on the full-size map. */
  public onTeleportCar?: (x: number, z: number) => void;
  /** Confirmed jump to an MTB trailhead (arrives on the MTB). */
  public onTeleportTrails?: (parkId?: string) => void;
  /** Where each MTB park jump lands, and the name on its button (set by main.ts). */
  public trailheadJumps: Array<{ id: string; x: number; z: number; label: string; title: string }> = [];

  constructor(private readonly locator: StreetLocator) {
    // Minimap canvases at device resolution so roads stay crisp on HiDPI screens
    this.radarCanvas.width = this.radarCanvas.height = Math.round(RADAR_SIZE * this.radarDpr);
    this.mapCache.width = this.mapCache.height = Math.round(CACHE_SIZE * this.radarDpr);
    this.buildFullMap();

    fetch(assetUrl('chunks/map-buildings.json'))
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

  /** Debug / captures: opens or closes the full map, optionally at a zoom (CSS px per metre) and centre. */
  public setMapView(open: boolean, zoom?: number, cx?: number, cz?: number): void {
    this.setMapOpen(open);
    if (!open) return;
    if (zoom !== undefined) this.mapZoom = zoom;
    if (cx !== undefined && cz !== undefined) {
      this.mapFollow = false;
      this.mapCx = cx;
      this.mapCz = cz;
    }
    this.mapDirty = true;
  }

  public setIntroActive(active: boolean): void {
    this.hudEl.classList.toggle('intro-active', active);
  }

  /** Shows or retracts the top/bottom cinematic letterbox bars. */
  public setCinemaBars(active: boolean): void {
    document.getElementById('cinema-bars')?.classList.toggle('active', active);
  }

  public setVehicleMode(mode: HudVehicleMode): void {
    this.vehicleMode = mode;
    this.lastRadarX = NaN; // the minimap zooms for the new mover
    // The analog GT-R dial belongs to the car; bicycles get a Garmin-style speed computer
    this.speedPanelEl.classList.toggle('gauge-mode', mode === 'car');
    this.speedPanelEl.classList.toggle('bike-computer-mode', mode === 'roadbike' || mode === 'mtb');
    this.syncSpeedPanelVisibility();
    this.gauge.resetClock();
    const labels: Record<HudVehicleMode, [string, string, string]> = {
      car: ['NISSAN SKYLINE R34', '#38bdf8', ''],
      roadbike: ['ROWER SZOSOWY', '#fb7185', 'AERO CARBON'],
      mtb: ['MTB FULL SUSPENSION', '#2dd4bf', 'ENDURO 29"'],
      foot: ['PIESZO', '#facc15', ''],
      boat: ['ŁÓDŹ MOTOROWA', '#7dd3fc', VENUES.marina.sign],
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

  /** Hides the speed panel while the in-car camera shows the real dashboard gauges, or while on foot. */
  public setSpeedPanelHidden(hidden: boolean): void {
    this.cockpitHidden = hidden;
    this.syncSpeedPanelVisibility();
  }

  private syncSpeedPanelVisibility(): void {
    this.speedPanelEl.classList.toggle('cockpit-hidden', this.cockpitHidden || this.vehicleMode === 'foot');
  }

  private readonly cableDest = document.getElementById('funicular-destination')!;
  private readonly cableClock = document.getElementById('funicular-time')!;
  private readonly cableProgress = document.getElementById('funicular-progress')!;

  public setFunicular(destination: string, moving: boolean, seconds: number, progress: number): void {
    if (this.cableDest.textContent !== destination) this.cableDest.textContent = destination;
    const label = moving ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : `Odjazd za ${seconds} s`;
    if (this.cableClock.textContent !== label) this.cableClock.textContent = label;
    this.cableProgress.style.transform = `scaleX(${progress.toFixed(3)})`;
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

  /** Places to discover and which are found: the counter and both maps redraw from this. */
  public setDiscoveries(marks: readonly HudDiscoveryMark[]): void {
    this.discoveryMarks = marks;
    const found = marks.filter((m) => m.found).length;
    this.dcFoundEl.textContent = String(found);
    this.dcTotalEl.textContent = String(marks.length);
    const complete = marks.length > 0 && found === marks.length;
    this.discoveryChipEl.classList.toggle('complete', complete);
    this.mapDiscoveriesEl.textContent = `★ ${found} / ${marks.length}`;
    this.mapDiscoveriesEl.classList.toggle('complete', complete);
    // Both maps paint markers over their cached street map: make them draw again
    this.lastRadarX = NaN;
    this.mapDirty = true;
  }

  /**
   * The nearest place still to find, or null (all found, or none this mover can reach).
   * DOM writes happen only when the shown text or the arrow's step changes.
   */
  public setDiscoveryTarget(target: HudDiscoveryTarget | null): void {
    const id = target?.id ?? null;
    if (id !== this.discoveryTargetId) {
      this.discoveryTargetId = id;
      this.lastRadarX = NaN;
      this.mapDirty = true;
    }
    this.dcTargetEl.classList.toggle('hidden', !target);
    if (!target) return;
    if (target.name !== this.lastTargetName) {
      this.lastTargetName = target.name;
      this.dcNameEl.textContent = target.name;
    }
    const dist = target.distance <= 0 ? 'tutaj' : formatDistance(target.distance);
    if (dist !== this.lastTargetDist) {
      this.lastTargetDist = dist;
      this.dcDistEl.textContent = dist;
    }
    // In 4-degree steps: smooth enough to steer by, one style write every few frames at most.
    // The CSS transition eases between writes, so the written angle keeps winding past ±180°
    // instead of jumping back a full turn (which the arrow would visibly spin through).
    const step = Math.round((-target.relAngle * 180) / Math.PI / 4) * 4;
    const prev = Number.isFinite(this.lastTargetAngle) ? this.lastTargetAngle : step;
    const turn = ((((step - prev) % 360) + 540) % 360) - 180;
    if (turn !== 0 || !Number.isFinite(this.lastTargetAngle)) {
      this.lastTargetAngle = prev + turn;
      this.dcArrowEl.style.transform = `rotate(${this.lastTargetAngle}deg)`;
    }
  }

  /** The card for a newly found place; it fades itself out. */
  public showDiscovery(name: string, found: number, total: number, complete: boolean): void {
    this.dCardNameEl.textContent = name;
    this.dCardProgressEl.textContent = `${found} / ${total}`;
    this.dCardEl.classList.toggle('complete', complete);
    // Restart the entrance animation when one card follows another
    this.dCardEl.classList.add('hidden');
    void this.dCardEl.offsetWidth;
    this.dCardEl.classList.remove('hidden');
    if (this.dCardTimer !== null) window.clearTimeout(this.dCardTimer);
    this.dCardTimer = window.setTimeout(() => {
      this.dCardEl.classList.add('hidden');
      this.dCardTimer = null;
    }, complete ? 6500 : 4200);
  }

  /** Shows the full map's jumps to the MTB trailheads (an MTB pictogram and `label` on each button). */
  public setTrailheadJumps(jumps: Array<{ id: string; x: number; z: number; label: string; title: string }>): void {
    this.trailheadJumps = jumps;
    const group = this.mapModal?.querySelector<HTMLElement>('.map-shortcuts');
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
      btn.addEventListener('click', () => this.selectTrailheadJump?.(j));
      group.appendChild(btn);
    }
  }
  private selectTrailheadJump?: (j: { id: string; x: number; z: number; label: string; title: string }) => void;

  /** Open run gates (and their best times); the maps redraw from this. */
  public setRunMarks(marks: readonly HudRunMark[]): void {
    this.runMarks = marks;
    this.lastRadarX = NaN;
    this.mapDirty = true;
  }

  /** Called every frame; the maps are redrawn only when a vehicle moved, appeared or was taken. */
  public setVehicleMarks(marks: readonly HudVehicleMark[]): void {
    const old = this.vehicleMarks;
    const same =
      old.length === marks.length &&
      marks.every((m, i) => old[i].id === m.id && Math.abs(old[i].x - m.x) < 0.5 && Math.abs(old[i].z - m.z) < 0.5);
    if (same) return;
    this.vehicleMarks = marks.map((m) => ({ ...m }));
    this.lastRadarX = NaN;
    this.mapDirty = true;
  }

  /** The finish of the run being timed, or null. */
  public setRunFinish(finish: HudRunFinish | null): void {
    if (finish === this.runFinish) return;
    this.runFinish = finish;
    this.lastRadarX = NaN;
    this.mapDirty = true;
  }

  /** Id of the route the maps draw as the active one, or null (debug state). */
  public get activeRouteId(): string | null {
    return this.activeRoute?.id ?? null;
  }

  /** Every run's route (the full map draws them faintly, so the starts and where they lead show). */
  public setRunRoutes(routes: readonly HudRunRoute[]): void {
    this.runRoutes = routes;
    this.mapDirty = true;
  }

  /**
   * The route being run (or previewed at its gate), how far along it the player is (m), and the
   * next checkpoint; null clears it. Cheap to call every frame: the maps redraw only on change.
   */
  public setActiveRoute(route: HudRunRoute | null, progress = 0, cpX = 0, cpZ = 0): void {
    const cpMoved = !!route && (!this.activeCp || this.activeCp.x !== cpX || this.activeCp.z !== cpZ);
    if (route === this.activeRoute && Math.abs(progress - this.activeProgress) < 2 && !cpMoved) return;
    this.activeRoute = route;
    this.activeProgress = progress;
    if (route) {
      if (!this.activeCp) this.activeCp = { x: cpX, z: cpZ };
      this.activeCp.x = cpX;
      this.activeCp.z = cpZ;
    } else {
      this.activeCp = null;
    }
    this.lastRadarX = NaN;
    this.mapDirty = true;
  }

  /**
   * Strokes the part of a route between arc lengths s0 and s1, through `map` (world to canvas).
   * Uses ctx's current path state; the caller sets the style and strokes.
   */
  private traceRoute(ctx: CanvasRenderingContext2D, r: HudRunRoute, s0: number, s1: number, map: (x: number, z: number) => [number, number]): void {
    const n = r.xs.length;
    let started = false;
    for (let i = 0; i < n - 1; i++) {
      const a = r.cum[i];
      const b = r.cum[i + 1];
      if (b < s0 || a > s1) continue;
      const l = b - a || 1;
      const t0 = Math.max(0, (s0 - a) / l);
      const t1 = Math.min(1, (s1 - a) / l);
      const dx = r.xs[i + 1] - r.xs[i];
      const dz = r.zs[i + 1] - r.zs[i];
      if (!started) {
        const [px, py] = map(r.xs[i] + dx * t0, r.zs[i] + dz * t0);
        ctx.moveTo(px, py);
        started = true;
      }
      const [qx, qy] = map(r.xs[i] + dx * t1, r.zs[i] + dz * t1);
      ctx.lineTo(qx, qy);
    }
  }

  /** The active route: the part behind grey, the part ahead in the mover's colour on a white casing. */
  private drawActiveRoute(ctx: CanvasRenderingContext2D, map: (x: number, z: number) => [number, number], width: number): void {
    const r = this.activeRoute;
    if (!r) return;
    const end = r.cum[r.cum.length - 1];
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (this.activeProgress > 0.5) {
      ctx.beginPath();
      this.traceRoute(ctx, r, 0, this.activeProgress, map);
      ctx.strokeStyle = 'rgba(100, 116, 139, 0.75)';
      ctx.lineWidth = width * 0.6;
      ctx.stroke();
    }
    ctx.beginPath();
    this.traceRoute(ctx, r, this.activeProgress, end, map);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = width + 3;
    ctx.stroke();
    ctx.strokeStyle = moverCss(r.mover);
    ctx.lineWidth = width;
    ctx.stroke();
    if (this.activeCp) {
      const [cx, cy] = map(this.activeCp.x, this.activeCp.z);
      ctx.beginPath();
      ctx.arc(cx, cy, width * 0.95, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = width * 0.55;
      ctx.strokeStyle = moverCss(r.mover);
      ctx.stroke();
    }
  }

  /** A gate: a white disc in the mover's colour with its pictogram. `size` is the radius in CSS px. */
  private drawRunMark(ctx: CanvasRenderingContext2D, px: number, py: number, mover: MoverKind, size: number): void {
    const color = moverCss(mover);
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
    ctx.shadowBlur = 3;
    ctx.beginPath();
    ctx.arc(px, py, size, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
    drawMoverIcon(ctx, mover, px, py + size * 0.05, size * 1.45, color);
  }

  /** A vehicle to get into: a filled badge (a run's gate is a white disc with the same icon). */
  private drawVehicleMark(ctx: CanvasRenderingContext2D, px: number, py: number, kind: MoverKind, size: number): void {
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
    ctx.shadowBlur = 4;
    ctx.beginPath();
    ctx.roundRect(px - size, py - size, size * 2, size * 2, size * 0.55);
    ctx.fillStyle = moverCss(kind);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
    drawMoverIcon(ctx, kind, px, py, size * 1.5, '#ffffff');
  }

  /** The vehicles on the full map; ones standing together (the bike rack) are drawn side by side. */
  private drawVehiclesOnMap(ctx: CanvasRenderingContext2D, w: number, h: number, k: number, dpr: number): void {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const size = 11;
    const gap = size * 2 + 3;
    const placed: Array<[number, number]> = [];
    for (const m of this.vehicleMarks) {
      let px = (w / 2 + (m.x - this.mapCx) * k) / dpr;
      const py = (h / 2 + (m.z - this.mapCz) * k) / dpr;
      if (px < -60 || py < -20 || px > w / dpr + 60 || py > h / dpr + 20) continue;
      for (let i = 0; i < placed.length; i++) {
        const hit = placed.find(([x, y]) => Math.abs(x - px) < gap - 0.5 && Math.abs(y - py) < gap - 0.5);
        if (!hit) break;
        px = hit[0] + gap;
      }
      placed.push([px, py]);
      this.drawVehicleMark(ctx, px, py, m.kind, size);
    }
    ctx.restore();
  }

  /** The finish: a chequered disc ringed in the mover's colour. */
  private drawRunFinish(ctx: CanvasRenderingContext2D, px: number, py: number, mover: MoverKind, size: number): void {
    ctx.save();
    ctx.translate(px, py);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.beginPath();
    ctx.arc(0, 0, size * 1.9, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, 0, size, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.save();
    ctx.clip();
    const cell = size / 2;
    ctx.fillStyle = '#111827';
    for (let i = -2; i < 2; i++) {
      for (let j = -2; j < 2; j++) if ((i + j) % 2 === 0) ctx.fillRect(i * cell, j * cell, cell, cell);
    }
    ctx.restore();
    ctx.strokeStyle = moverCss(mover);
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.restore();
  }

  /** Gates (with best times) and the finish on the full map. */
  private drawRunsOnMap(ctx: CanvasRenderingContext2D, w: number, h: number, k: number, dpr: number): void {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `800 ${12}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.lineJoin = 'round';
    ctx.textBaseline = 'middle';
    // Gates close together (the trailheads at the pass) keep their best times apart: each label
    // moves down or up a line until it clears the ones already written
    const labels: Array<[number, number, number]> = [];
    for (const mark of this.runMarks) {
      const px = (w / 2 + (mark.x - this.mapCx) * k) / dpr;
      const py = (h / 2 + (mark.z - this.mapCz) * k) / dpr;
      if (px < -60 || py < -20 || px > w / dpr + 60 || py > h / dpr + 20) continue;
      this.drawRunMark(ctx, px, py, mark.mover, 10);
      if (mark.best !== null) {
        const text = formatRunTime(mark.best);
        const tw = ctx.measureText(text).width;
        let ly = py;
        for (let step = 1; step < 12; step++) {
          if (!labels.some(([lx, lyy, lw]) => Math.abs(lyy - ly) < 14 && px + 14 < lx + lw && lx < px + 14 + tw)) break;
          ly = py + Math.ceil(step / 2) * 14 * (step % 2 ? 1 : -1);
        }
        labels.push([px + 14, ly, tw]);
        ctx.textAlign = 'left';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
        ctx.lineWidth = 3.2;
        ctx.strokeText(text, px + 14, ly);
        ctx.fillStyle = mark.medal ? (mark.medal === 'silver' ? '#64748b' : MEDAL_CSS[mark.medal]) : '#3c4043';
        ctx.fillText(text, px + 14, ly);
      }
    }
    const f = this.runFinish;
    if (f) {
      const px = (w / 2 + (f.x - this.mapCx) * k) / dpr;
      const py = (h / 2 + (f.z - this.mapCz) * k) / dpr;
      const reach = f.radius * (k / dpr);
      if (reach > 12) {
        ctx.beginPath();
        ctx.arc(px, py, reach, 0, Math.PI * 2);
        ctx.strokeStyle = moverCss(f.mover);
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      this.drawRunFinish(ctx, px, py, f.mover, 8);
    }
    ctx.restore();
  }

  /**
   * Discovery markers in canvas pixels: a gold ring with "?" for a place still to find, a
   * filled gold star for a found one, and an extra halo around the suggested next target.
   * `size` is the marker radius in CSS px; the context is set up in CSS px.
   */
  private drawDiscoveryMark(ctx: CanvasRenderingContext2D, px: number, py: number, mark: HudDiscoveryMark, size: number): void {
    ctx.save();
    ctx.translate(px, py);
    if (mark.id === this.discoveryTargetId) {
      ctx.fillStyle = 'rgba(245, 183, 0, 0.22)';
      ctx.beginPath();
      ctx.arc(0, 0, size * 1.9, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
    ctx.shadowBlur = 3;
    ctx.beginPath();
    if (mark.found) {
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? size * 1.15 : size * 0.5;
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath();
      ctx.fillStyle = DISCOVERY_GOLD;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    } else {
      ctx.arc(0, 0, size, 0, Math.PI * 2);
      ctx.fillStyle = '#1f2937';
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = DISCOVERY_GOLD;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = DISCOVERY_GOLD;
      ctx.font = `800 ${Math.round(size * 1.25)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('?', 0, size * 0.08);
    }
    ctx.restore();
  }

  /** Discovery markers on the full map (north-up, k canvas px per metre, centred on mapCx / mapCz). */
  private drawDiscoveriesOnMap(ctx: CanvasRenderingContext2D, w: number, h: number, k: number, dpr: number): void {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `700 ${12}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.lineJoin = 'round';
    for (const mark of this.discoveryMarks) {
      const px = (w / 2 + (mark.x - this.mapCx) * k) / dpr;
      const py = (h / 2 + (mark.z - this.mapCz) * k) / dpr;
      if (px < -60 || py < -20 || px > w / dpr + 60 || py > h / dpr + 20) continue;
      // A landmark pin with its own label already names most of these places: the marker
      // then sits on that pin (the label starts just right of it) and adds no second label
      let pin = this.discoveryLandmarkPin.get(mark.id);
      if (pin === undefined) {
        const l = mark.landmark ? LANDMARKS.find((lm) => lm.id === mark.landmark) : undefined;
        pin = l ? { x: l.x, z: l.z } : null;
        this.discoveryLandmarkPin.set(mark.id, pin);
      }
      // The place's reach, to scale, once the map is zoomed in far enough to show it
      const reach = mark.radius * (k / dpr);
      if (reach > 12) {
        ctx.beginPath();
        ctx.arc(px, py, reach, 0, Math.PI * 2);
        ctx.fillStyle = mark.found ? 'rgba(245, 183, 0, 0.10)' : 'rgba(245, 183, 0, 0.16)';
        ctx.fill();
        ctx.setLineDash(mark.found ? [] : [5, 4]);
        ctx.strokeStyle = 'rgba(214, 158, 0, 0.75)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (pin) {
        this.drawDiscoveryMark(ctx, (w / 2 + (pin.x - this.mapCx) * k) / dpr, (h / 2 + (pin.z - this.mapCz) * k) / dpr, mark, 6.5);
        continue;
      }
      this.drawDiscoveryMark(ctx, px, py, mark, 8);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = 3.2;
      ctx.strokeText(mark.name, px + 13, py);
      ctx.fillStyle = mark.found ? '#8a6500' : '#3c4043';
      ctx.fillText(mark.name, px + 13, py);
    }
    ctx.restore();
  }

  /**
   * Where the player is (StreetLocator, computed once a frame in main.ts): the street plate
   * above the minimap and the road the minimap highlights. The DOM is touched only when
   * the text changes; a new street plays a short flash on the plate.
   */
  public setLocation(loc: PlayerLocation): void {
    this.location = loc;
    const key = `${loc.kind}|${loc.title}|${loc.detail}`;
    if (key === this.lastPlaceKey) return;
    const titleChanged = !this.lastPlaceKey.startsWith(`${loc.kind}|${loc.title}|`);
    this.lastPlaceKey = key;
    const street = loc.kind === 'street' ? loc.street : null;
    this.placeEl.dataset.kind = loc.kind;
    this.streetPrefixEl.textContent = street?.prefix ?? '';
    this.streetPrefixEl.hidden = !street?.prefix;
    this.streetFit.set(street ? streetNameForms(street.main) : [loc.title]);
    this.placeDetailEl.textContent = loc.detail;
    if (titleChanged) {
      this.placeEl.classList.remove('sp-changed');
      void this.placeEl.offsetWidth;
      this.placeEl.classList.add('sp-changed');
    }
    if (loc.roadName !== this.radarLabelsKey) this.radarLabelsX = NaN;
  }

  public update(
    car: CarState,
    timeOfDayHours: number,
    headlightsOn: boolean
  ): void {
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

    this.streetFit.tick();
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
    labels: boolean,
    minRoadPx = 3.2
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
      // A darker shoreline, so the water's edge reads at a glance on the small minimap
      ctx.strokeStyle = MAP.shore;
      ctx.lineWidth = 1.4 * u;
      ctx.stroke();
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
    // Jezioro Międzybrodzkie below Zapora w Tresnej, and the reservoir on top of Żar
    for (const water of [LOWER_LAKE_POLYGON, UPPER_RESERVOIR_POLYGON]) {
      if (water.length < 3) continue;
      ctx.beginPath();
      water.forEach(([lx, lz], i) => (i === 0 ? ctx.moveTo(lx, lz) : ctx.lineTo(lx, lz)));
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

    if (near(SCHOOL.x, SCHOOL.z, 80)) drawSchoolGroundOnMap(ctx, u);

    // Building footprints (Zarzecze core + lazy-loaded outer basin)
    ctx.fillStyle = MAP.building;
    const drawFootprint = (x: number, z: number, bw: number, bd: number, rot: number) => {
      if (!near(x, z, 30)) return;
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      const hw = bw / 2;
      const hd = bd / 2;
      ctx.beginPath();
      // OSM footprint frame: local x along (cos rot, sin rot), as the houses are built
      ctx.moveTo(x + hw * c - hd * s, z + hw * s + hd * c);
      ctx.lineTo(x - hw * c - hd * s, z - hw * s + hd * c);
      ctx.lineTo(x - hw * c + hd * s, z - hw * s - hd * c);
      ctx.lineTo(x + hw * c + hd * s, z + hw * s - hd * c);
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
      // Line 139 across the whole map, one unbroken path through each visible stretch so the
      // ticks run on round its bends instead of restarting at every vertex
      for (const rail of OSM_RAILWAYS) {
        let open = false;
        for (let i = 0; i < rail.points.length - 1; i++) {
          const [x1, z1] = rail.points[i];
          const [x2, z2] = rail.points[i + 1];
          if (!segNear(x1, z1, x2, z2)) {
            open = false;
            continue;
          }
          if (!open) ctx.moveTo(x1, z1);
          ctx.lineTo(x2, z2);
          open = true;
        }
      }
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
    const minW = minRoadPx * u;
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

    // MTB downhill trails around Przełęcz Przegibek (coloured by difficulty, with a light casing)
    const trailW = Math.max(2.6 * u, 3.6);
    for (const trail of MTB_TRAILS) {
      const xs = trail.xs;
      const zs = trail.zs;
      let any = false;
      ctx.beginPath();
      for (let i = 0; i < xs.length - 1; i++) {
        if (!segNear(xs[i], zs[i], xs[i + 1], zs[i + 1])) continue;
        ctx.moveTo(xs[i], zs[i]);
        ctx.lineTo(xs[i + 1], zs[i + 1]);
        any = true;
      }
      if (!any) continue;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = trailW + 1.8 * u;
      ctx.stroke();
      ctx.strokeStyle = trail.css;
      ctx.lineWidth = trailW;
      ctx.stroke();
    }

    // Landmarks as small white-rimmed pins; the many small places (shops, cafés, hotels) only
    // once the streets around them are readable
    const showMinor = k / lp > 0.45;
    for (const lm of LANDMARKS) {
      if (!near(lm.x, lm.z, 20)) continue;
      if (lm.minor && !showMinor) continue;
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
    // Major places first, each beside its pin where there is room: to the right, the left, below
    // or above. One with no room is left out until the map is zoomed in. The markers drawn over
    // the sheet (vehicles, gates, discoveries) keep their places
    const labelMinor = k / lp > 0.9;
    const taken: Array<[number, number, number, number]> = [];
    const lineH = 14 * lp;
    const keep = (x: number, z: number, r: number) => taken.push([sx(x) - r * lp, sz(z) - r * lp, sx(x) + r * lp, sz(z) + r * lp]);
    for (const m of this.vehicleMarks) keep(m.x, m.z, 12);
    for (const m of this.runMarks) keep(m.x, m.z, 11);
    for (const m of this.discoveryMarks) {
      const pin = m.landmark ? LANDMARKS.find((lm) => lm.id === m.landmark) : undefined;
      keep(pin?.x ?? m.x, pin?.z ?? m.z, 7);
      if (!pin) taken.push([sx(m.x) + 13 * lp, sz(m.z) - lineH / 2, sx(m.x) + 13 * lp + ctx.measureText(m.name).width, sz(m.z) + lineH / 2]);
    }
    for (const pass of [false, true]) {
      for (const lm of LANDMARKS) {
        if (!!lm.minor !== pass || !near(lm.x, lm.z, 0)) continue;
        if (lm.minor && !labelMinor) continue;
        const tw = ctx.measureText(lm.name).width;
        const px = sx(lm.x);
        const py = sz(lm.z);
        const spots = [[px + 8 * lp, py], [px - 8 * lp - tw, py], [px - tw / 2, py + 15 * lp], [px - tw / 2, py - 15 * lp]];
        const at = spots.find(([x, y]) => !taken.some(([a, b, c, d]) => x < c && x + tw > a && y - lineH / 2 < d && y + lineH / 2 > b));
        if (!at) continue;
        taken.push([at[0], at[1] - lineH / 2, at[0] + tw, at[1] + lineH / 2]);
        halo(lm.name, at[0], at[1], '#3c4043');
      }
    }
  }

  /** The minimap's window is the expensive part: repainted only when the player nears its edge. */
  private renderMapCache(cx: number, cz: number): void {
    const size = this.mapCache.width;
    this.paintMap(this.mapCacheCtx, size, size, cx, cz, this.radarScale * this.radarDpr, this.radarDpr, false, 4.4);
    this.cacheX = cx;
    this.cacheZ = cz;
    this.cacheScale = this.radarScale;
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
    this.mapModal = modal;
    this.mapCanvas = modal.querySelector('.map-canvas') as HTMLCanvasElement;
    this.mapCtx = this.mapCanvas.getContext('2d', { alpha: false })!;
    this.mapPlaceEl = modal.querySelector('.map-place-name') as HTMLElement;
    this.mapScaleBar = modal.querySelector('.map-scale-bar') as HTMLElement;
    this.mapScaleText = modal.querySelector('.map-scale-text') as HTMLElement;
    this.mapConfirmEl = modal.querySelector('.map-teleport-confirm') as HTMLElement;
    this.mapConfirmTitleEl = modal.querySelector('.map-teleport-title') as HTMLElement;
    this.mapConfirmSubEl = modal.querySelector('.map-teleport-sub') as HTMLElement;
    this.mapDiscoveriesEl = modal.querySelector('.map-discoveries') as HTMLElement;
    const locateBtn = modal.querySelector('.map-locate') as HTMLElement;

    const clearTeleport = () => {
      if (!this.teleportTarget) return;
      this.teleportTarget = null;
      this.mapConfirmEl.classList.add('hidden');
      this.mapDirty = true;
    };
    const confirmTeleport = () => {
      if (!this.teleportTarget) return;
      const { x, z, mtb } = this.teleportTarget;
      clearTeleport();
      this.setMapOpen(false);
      if (mtb) this.onTeleportTrails?.(mtb);
      else this.onTeleportCar?.(x, z);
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
      const next = Math.min(4, Math.max(0.04, this.mapZoom * factor));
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
        // (a trackpad's pinch comes as a wheel with Ctrl and small steps)
        zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - rect.left, e.clientY - rect.top);
      },
      { passive: false }
    );
    locateBtn.addEventListener('click', () => {
      this.mapFollow = true;
      this.mapDirty = true;
    });

    // Drag to pan, two fingers to pan and zoom about the point between them; on touch screens
    // also recognise double-tap (iOS Safari does not fire dblclick reliably on a canvas with
    // touch-action: none and pointer capture).
    let drag: { id: number; x: number; y: number; dist: number } | null = null;
    const fingers = new Map<number, { x: number; y: number }>();
    let lastDragDist = 0;
    let lastTouchTap = { t: 0, x: 0, y: 0 };
    let handledTouchDoubleTapAt = 0;
    this.mapCanvas.addEventListener('pointerdown', (e) => {
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.mapCanvas.setPointerCapture(e.pointerId);
      this.mapCanvas.classList.add('dragging');
      // A second finger makes it a pinch: neither of them is a tap any more
      if (fingers.size > 1) {
        drag = null;
        lastDragDist = Infinity;
        lastTouchTap.t = 0;
      } else drag = { id: e.pointerId, x: e.clientX, y: e.clientY, dist: 0 };
    });
    this.mapCanvas.addEventListener('pointermove', (e) => {
      const finger = fingers.get(e.pointerId);
      if (finger && fingers.size === 2) {
        const [other] = [...fingers].filter(([id]) => id !== e.pointerId).map(([, f]) => f);
        const before = Math.hypot(finger.x - other.x, finger.y - other.y);
        const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
        // The middle of the two moved by half of what this one did
        this.mapCx -= (e.clientX - finger.x) / 2 / this.mapZoom;
        this.mapCz -= (e.clientY - finger.y) / 2 / this.mapZoom;
        finger.x = e.clientX;
        finger.y = e.clientY;
        const rect = this.mapCanvas.getBoundingClientRect();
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
      this.mapCx -= dx / this.mapZoom;
      this.mapCz -= dy / this.mapZoom;
      drag.x = e.clientX;
      drag.y = e.clientY;
      this.mapFollow = false;
      this.mapDirty = true;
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
            const rect = this.mapCanvas.getBoundingClientRect();
            const rawX = this.mapCx + (e.clientX - rect.left - rect.width / 2) / this.mapZoom;
            const rawZ = this.mapCz + (e.clientY - rect.top - rect.height / 2) / this.mapZoom;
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
      if (fingers.size === 0) this.mapCanvas.classList.remove('dragging');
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
      const loc = this.locator.locate(road.x, road.z);
      this.mapConfirmTitleEl.textContent = label ?? (loc.detail ? `${loc.title} • ${loc.detail}` : loc.title);
      this.mapConfirmSubEl.textContent = `Odległość: ${distText}`;
      this.mapConfirmEl.classList.remove('hidden');
      this.mapDirty = true;
    };

    const shortcuts: Record<string, { x: number; z: number; label: string }> = {
      osp: { x: -235, z: 247, label: 'OSP Zarzecze' },
      pitch: { x: -418, z: 686, label: 'Boisko • ul. Sportowa' },
      przegibek: { x: 1335, z: -7569, label: 'Passo di Przegibek • start (ul. Bielska)' },
    };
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
    this.mapCanvas.addEventListener('dblclick', (e) => {
      if (lastDragDist > 6 || performance.now() - handledTouchDoubleTapAt < 450) return;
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

    // Routes of the runs: all faint, the one being run bold with how far along it the player is
    {
      const map = (wx: number, wz: number): [number, number] => [w / 2 + (wx - this.mapCx) * k, h / 2 + (wz - this.mapCz) * k];
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const r of this.runRoutes) {
        if (r.id === this.activeRoute?.id) continue;
        ctx.beginPath();
        this.traceRoute(ctx, r, 0, Infinity, map);
        ctx.strokeStyle = moverCss(r.mover);
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 3 * dpr;
        ctx.setLineDash([2 * dpr, 5 * dpr]);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      this.drawActiveRoute(ctx, map, 5 * dpr);
      ctx.restore();
    }
    this.drawDiscoveriesOnMap(ctx, w, h, k, dpr);
    this.drawRunsOnMap(ctx, w, h, k, dpr);
    this.drawVehiclesOnMap(ctx, w, h, k, dpr);

    if (this.loopTarget) {
      const p = this.loopTarget;
      ctx.save();
      ctx.beginPath();
      ctx.arc(w/2 + (p.x-this.mapCx)*k, h/2 + (p.z-this.mapCz)*k, Math.max(13*dpr,p.radius*k), 0, Math.PI*2);
      ctx.strokeStyle = '#10263b';
      ctx.lineWidth = 6*dpr;
      ctx.stroke();
      ctx.strokeStyle = '#d5ff78';
      ctx.lineWidth = 3*dpr;
      ctx.stroke();
      ctx.restore();
    }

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

    const here = this.location;
    this.mapPlaceEl.textContent = here ? (here.detail ? `${here.title} • ${here.detail}` : here.title) : '';
    // Scale bar: a round distance close to 90 px wide
    const target = 90 / this.mapZoom;
    const pow = Math.pow(10, Math.floor(Math.log10(target)));
    const metres = [1, 2, 5, 10].map((m) => m * pow).filter((m) => m <= target).pop() ?? pow;
    this.mapScaleBar.style.width = `${(metres * this.mapZoom).toFixed(1)}px`;
    this.mapScaleText.textContent = metres >= 1000 ? `${metres / 1000} km` : `${metres} m`;
  }

  /**
   * Street-map style minimap, heading-up. The map itself is painted once into an offscreen
   * window and reused: a frame costs one image blit plus the overlay (the road being
   * followed in blue, a few street names, north, places to discover), and frames where the
   * mover has not moved cost nothing. Touch screens get a smaller tile, redrawn at most
   * ~20 times a second.
   */
  private drawRadar(car: CarState): void {
    const touch = document.documentElement.classList.contains('touch-ui');
    if (touch) return; // minimap is hidden on mobile (toolbar map icon opens the full map)
    const size = RADAR_SIZE;
    const scale = RADAR_SCALE[this.vehicleMode];
    if (size !== this.radarSize) {
      this.radarSize = size;
      this.radarCanvas.width = this.radarCanvas.height = Math.round(size * this.radarDpr);
      this.lastRadarX = NaN;
    }
    if (scale !== this.radarScale) {
      this.radarScale = scale;
      this.lastRadarX = NaN;
      this.radarLabelsX = NaN;
    }
    const x = car.position.x;
    const z = car.position.z;
    const heading = car.heading;
    if (
      Math.abs(x - this.lastRadarX) < 0.15 &&
      Math.abs(z - this.lastRadarZ) < 0.15 &&
      Math.abs(heading - this.lastRadarHeading) < 0.002 &&
      getStreamedRoadsRevision() === this.radarLabelsRevision
    ) {
      return;
    }
    const now = performance.now();
    if (touch && Number.isFinite(this.lastRadarX) && now - this.lastRadarDraw < 50) return;
    this.lastRadarDraw = now;
    this.lastRadarX = x;
    this.lastRadarZ = z;
    this.lastRadarHeading = heading;

    // Repaint the cached window only when the view would reach past its edge
    const viewRadius = Math.ceil((size / 2) * Math.SQRT2); // the view rotates
    const reach = (CACHE_SIZE / 2 - viewRadius) / scale;
    if (this.cacheScale !== scale || !(Math.abs(x - this.cacheX) < reach && Math.abs(z - this.cacheZ) < reach)) {
      this.renderMapCache(x, z);
    }

    // Street names and the followed road around here, refreshed every ~15 m of travel
    const road = this.location?.roadName ?? null;
    const viewMetres = viewRadius / scale;
    const revision = getStreamedRoadsRevision(); // chunks streaming in bring their streets
    if (
      !(Math.abs(x - this.radarLabelsX) + Math.abs(z - this.radarLabelsZ) < 15) ||
      road !== this.radarLabelsKey ||
      revision !== this.radarLabelsRevision
    ) {
      this.radarLabelsRevision = revision;
      this.radarLabelsX = x;
      this.radarLabelsZ = z;
      this.radarLabelsKey = road ?? '';
      const around = this.locator.streetsAround(x, z, viewMetres + 40, road && this.location?.kind !== 'lake' ? road : null);
      this.radarLabels = around.labels.filter((l) => l.raw !== road).map((l) => ({ text: l.name.main, x: l.x, z: l.z }));
      this.radarPieces = around.pieces;
    }

    const ctx = this.radarCtx;
    const dpr = this.radarDpr;
    const c = size / 2;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.save();
    ctx.translate(c, c);
    ctx.rotate(heading);
    ctx.drawImage(
      this.mapCache,
      (this.cacheX - x) * scale - CACHE_SIZE / 2,
      (this.cacheZ - z) * scale - CACHE_SIZE / 2,
      CACHE_SIZE,
      CACHE_SIZE
    );
    // The route of the run (it replaces the followed road), else the road being followed, in
    // blue as on a navigation app
    if (this.activeRoute) {
      this.drawActiveRoute(ctx, (wx, wz) => [(wx - x) * scale, (wz - z) * scale], touch ? 4 : 5);
    } else if (this.radarPieces.length > 0) {
      ctx.beginPath();
      const p = this.radarPieces;
      for (let i = 0; i < p.length; i += 4) {
        ctx.moveTo((p[i] - x) * scale, (p[i + 1] - z) * scale);
        ctx.lineTo((p[i + 2] - x) * scale, (p[i + 3] - z) * scale);
      }
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(26, 115, 232, 0.85)';
      ctx.lineWidth = touch ? 3.5 : 4.5;
      ctx.stroke();
    }
    ctx.restore();

    const cosH = Math.cos(heading);
    const sinH = Math.sin(heading);
    const toScreen = (wx: number, wz: number): [number, number] => {
      const dx = (wx - x) * scale;
      const dz = (wz - z) * scale;
      return [c + dx * cosH - dz * sinH, c + dx * sinH + dz * cosH];
    };

    // Street names, upright, nearest first, none over another or over the player
    ctx.font = `700 ${touch ? 10 : 11.5}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    // North on the rim (drawn last, kept clear of labels): the N stays on true north
    const nr = c - (touch ? 10 : 12);
    const nx = c + sinH * nr;
    const ny = c - cosH * nr;
    const taken: Array<[number, number, number, number]> = [
      [c - 10, c - 10, c + 10, c + 10],
      [nx - 11, ny - 11, nx + 11, ny + 11],
    ];
    let placed = 0;
    const maxLabels = touch ? RADAR_LABELS_TOUCH : RADAR_LABELS;
    for (const l of this.radarLabels) {
      if (placed >= maxLabels) break;
      const [ax, ay] = toScreen(l.x, l.z);
      const w = ctx.measureText(l.text).width + 6;
      const h = touch ? 13 : 15;
      if (w > size - 8 || ay < 4 || ay > size - 4) continue;
      // Slid inside the tile, then nudged up or down a line if something is already there
      const sx = Math.min(size - 4 - w / 2, Math.max(4 + w / 2, ax));
      let box: [number, number, number, number] | null = null;
      for (const dy of [0, -h, h]) {
        const sy = ay + dy;
        const b: [number, number, number, number] = [sx - w / 2, sy - h / 2, sx + w / 2, sy + h / 2];
        if (b[1] < 4 || b[3] > size - 4) continue;
        if (taken.some((t) => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1])) continue;
        box = b;
        break;
      }
      if (!box) continue;
      const sy = (box[1] + box[3]) / 2;
      taken.push(box);
      placed++;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
      ctx.lineWidth = 3.5;
      ctx.strokeText(l.text, sx, sy);
      ctx.fillStyle = '#26303b';
      ctx.fillText(l.text, sx, sy);
    }

    // Places to discover, turned with the map; the suggested one stays pinned to the rim
    // in its direction when it lies beyond the minimap's edge
    const rim = c - 14;
    for (const mark of this.discoveryMarks) {
      let [sx, sy] = toScreen(mark.x, mark.z);
      sx -= c;
      sy -= c;
      const d = Math.hypot(sx, sy);
      const isTarget = mark.id === this.discoveryTargetId;
      if (d > rim) {
        if (!isTarget) continue;
        sx *= rim / d;
        sy *= rim / d;
      }
      this.drawDiscoveryMark(ctx, c + sx, c + sy, mark, touch ? (isTarget ? 6 : 5) : isTarget ? 7 : 6);
    }
    // Run gates in view, and the finish of the run being timed (pinned to the rim when beyond it)
    for (const mark of this.runMarks) {
      const [sx, sy] = toScreen(mark.x, mark.z);
      if (Math.hypot(sx - c, sy - c) > rim) continue;
      this.drawRunMark(ctx, sx, sy, mark.mover, touch ? 6.5 : 8);
    }
    for (const mark of this.vehicleMarks) {
      const [sx, sy] = toScreen(mark.x, mark.z);
      if (Math.hypot(sx - c, sy - c) > rim) continue;
      this.drawVehicleMark(ctx, sx, sy, mark.kind, 8);
    }
    if (this.runFinish) {
      let [sx, sy] = toScreen(this.runFinish.x, this.runFinish.z);
      sx -= c;
      sy -= c;
      const d = Math.hypot(sx, sy);
      if (d > rim) {
        sx *= rim / d;
        sy *= rim / d;
      }
      this.drawRunFinish(ctx, c + sx, c + sy, this.runFinish.mover, touch ? 6 : 7);
    }

    ctx.beginPath();
    ctx.arc(nx, ny, touch ? 7.5 : 9, 0, Math.PI * 2);
    ctx.fillStyle = '#1f2937';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = `800 ${touch ? 9 : 11}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.fillText('N', nx, ny + 0.5);

    // "You are here": heading-up, so the view cone always points up
    ctx.save();
    ctx.translate(c, c);
    if (touch) ctx.scale(0.8, 0.8);
    this.drawPlayerDot(ctx, 0);
    ctx.restore();
  }
}
