import * as THREE from 'three';

type EnvPreset = 'day' | 'sunset' | 'night' | 'overcast';

interface SkyPalette {
  zenith: string;
  midSky: string;
  horizon: string;
  sunColor: string;
  sunAlpha: number;
  sunX: number;
  sunY: number;
  groundTop: string;
  groundBot: string;
  cloudAlpha: number;
}

const PALETTES: Record<EnvPreset, SkyPalette> = {
  day: {
    zenith: '#1d4370',
    midSky: '#679cd0',
    horizon: '#eaf2ff',
    sunColor: '255, 250, 232',
    sunAlpha: 0.92,
    sunX: 148,
    sunY: 50,
    groundTop: '#2e3e30',
    groundBot: '#0c1014',
    cloudAlpha: 0.22,
  },
  sunset: {
    zenith: '#1c2b4a',
    midSky: '#7d4d58',
    horizon: '#f2a463',
    sunColor: '255, 206, 138',
    sunAlpha: 0.95,
    sunX: 112,
    sunY: 98,
    groundTop: '#332824',
    groundBot: '#0c0b0e',
    cloudAlpha: 0.28,
  },
  night: {
    zenith: '#050b16',
    midSky: '#0c1a30',
    horizon: '#1a2f4d',
    sunColor: '185, 215, 255',
    sunAlpha: 0.45,
    sunX: 360,
    sunY: 58,
    groundTop: '#0b1016',
    groundBot: '#05070a',
    cloudAlpha: 0.06,
  },
  overcast: {
    zenith: '#5b6773',
    midSky: '#7a8794',
    horizon: '#a3aeb8',
    sunColor: '235, 240, 246',
    sunAlpha: 0.22,
    sunX: 160,
    sunY: 58,
    groundTop: '#283029',
    groundBot: '#101417',
    cloudAlpha: 0.34,
  },
};

/**
 * Scene-wide dynamic Image-Based Lighting (PMREM `scene.environment`).
 * Pre-bakes 4 outdoor sky/horizon/ground reflection maps once at startup (day, sunset,
 * night, overcast) and updates `scene.environment` & `scene.environmentIntensity` with
 * time of day and weather so water, wet asphalt, windows, roofs, road signs, and vehicles
 * all share realistic outdoor reflections.
 */
export class EnvironmentIBL {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private maps: Partial<Record<EnvPreset, THREE.Texture>> = {};
  private pmrem: THREE.PMREMGenerator | null = null;
  private activePreset: EnvPreset = 'day';

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
    this.renderer = renderer;
    this.scene = scene;
    // Bake only the daytime map at boot; sunset / night / overcast bake lazily on first need
    // so mobile startup does not pay 4x PMREM cubemap passes upfront.
    this.scene.environment = this.getMap('day');
    this.scene.environmentIntensity = 0.85;
  }

  // PMREM textures contain GPU-only pixels. Let inactive presets bake on demand again.
  public restore(): void {
    this.maps = {};
    this.pmrem?.dispose();
    this.pmrem = null;
    this.scene.environment = this.getMap(this.activePreset);
  }

  private getMap(preset: EnvPreset): THREE.Texture {
    const cached = this.maps[preset];
    if (cached) return cached;
    if (!this.pmrem) {
      this.pmrem = new THREE.PMREMGenerator(this.renderer);
      this.pmrem.compileEquirectangularShader();
    }
    const tex = this.bake(this.pmrem, PALETTES[preset]);
    this.maps[preset] = tex;
    // Free the generator once all four presets have been baked
    if (Object.keys(this.maps).length === 4) {
      this.pmrem.dispose();
      this.pmrem = null;
    }
    return tex;
  }

  private bake(pmrem: THREE.PMREMGenerator, p: SkyPalette): THREE.Texture {
    const W = 512;
    const H = 256;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;

    // Upper hemisphere: sky gradient
    const sky = ctx.createLinearGradient(0, 0, 0, H * 0.52);
    sky.addColorStop(0.0, p.zenith);
    sky.addColorStop(0.55, p.midSky);
    sky.addColorStop(1.0, p.horizon);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H * 0.52);

    // Soft cloud bands
    if (p.cloudAlpha > 0) {
      ctx.fillStyle = `rgba(240, 245, 250, ${p.cloudAlpha})`;
      for (const [cx, cy, rx, ry] of [
        [105, 62, 74, 13],
        [275, 48, 92, 15],
        [425, 74, 78, 12],
        [195, 94, 62, 10],
      ]) {
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Sun / moon highlight disc
    const sunGrad = ctx.createRadialGradient(p.sunX, p.sunY, 2, p.sunX, p.sunY, 34);
    sunGrad.addColorStop(0.0, `rgba(${p.sunColor}, ${p.sunAlpha})`);
    sunGrad.addColorStop(0.42, `rgba(${p.sunColor}, ${p.sunAlpha * 0.3})`);
    sunGrad.addColorStop(1.0, `rgba(${p.sunColor}, 0.0)`);
    ctx.fillStyle = sunGrad;
    ctx.fillRect(p.sunX - 40, p.sunY - 40, 80, 80);

    // Lower hemisphere: dark Beskid foliage & asphalt ground
    const ground = ctx.createLinearGradient(0, H * 0.5, 0, H);
    ground.addColorStop(0.0, p.groundTop);
    ground.addColorStop(0.35, '#18201b');
    ground.addColorStop(1.0, p.groundBot);
    ctx.fillStyle = ground;
    ctx.fillRect(0, H * 0.5, W, H * 0.5);

    // A broken treeline against the bright horizon gives curved paint and
    // windows a readable reflection. Wrap the ridge at the panorama seam.
    ctx.fillStyle = p.groundTop;
    ctx.beginPath();
    ctx.moveTo(0, H * 0.5);
    for (let x = 0; x <= W; x++) {
      const a = x * 2 * Math.PI / W;
      const ridge = 9 + 4 * Math.cos(3 * a) + 3 * Math.sin(7 * a);
      const trees = 7 * Math.pow(0.5 + 0.5 * Math.sin(51 * a + 3 * Math.sin(11 * a)), 3);
      ctx.lineTo(x, H * 0.5 - ridge - trees);
    }
    ctx.lineTo(W, H * 0.5);
    ctx.fill();

    const equirect = new THREE.CanvasTexture(canvas);
    equirect.mapping = THREE.EquirectangularReflectionMapping;
    equirect.colorSpace = THREE.SRGBColorSpace;

    const rt = pmrem.fromEquirectangular(equirect);
    equirect.dispose();
    return rt.texture;
  }

  public update(
    timeOfDayHours: number,
    cloudCover: number,
    rainIntensity: number,
    lightningFlash = 0
  ): void {
    const sunY = Math.sin(((timeOfDayHours - 6) / 24) * Math.PI * 2);
    const dayFactor = THREE.MathUtils.clamp((sunY + 0.12) / 0.55, 0, 1);
    const sunsetFactor = THREE.MathUtils.clamp(1 - Math.abs(sunY - 0.12) / 0.28, 0, 1);

    let next: EnvPreset;
    if (dayFactor < 0.28) {
      next = 'night';
    } else if (cloudCover > 0.68 || rainIntensity > 0.2) {
      next = 'overcast';
    } else if (sunsetFactor > 0.48) {
      next = 'sunset';
    } else {
      next = 'day';
    }

    if (next !== this.activePreset) {
      this.activePreset = next;
      this.scene.environment = this.getMap(next);
    }

    // Smooth intensity scaling: wet surfaces & daylight reflect strongly, night stays moody
    const base =
      next === 'night'
        ? 0.42
        : next === 'overcast'
          ? 0.68 + rainIntensity * 0.25
          : 0.72 + dayFactor * 0.2;
    this.scene.environmentIntensity = base + lightningFlash * 0.65;
  }
}
