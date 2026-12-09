/** Adapt only the mobile 3D drawing buffer; CSS controls and simulation stay unchanged. */
export class AdaptiveRenderResolution {
  private maximum: number;
  private minimum: number;
  private ratio: number;
  private averageFrameSeconds = 0;
  private settlingSeconds = 0;
  private slowSeconds = 0;
  private fastSeconds = 0;

  constructor(private readonly mobile: boolean, devicePixelRatio: number) {
    this.maximum = this.maximumFor(devicePixelRatio);
    this.minimum = Math.min(0.9, this.maximum);
    this.ratio = this.maximum;
  }

  public get pixelRatio(): number { return this.ratio; }

  private maximumFor(devicePixelRatio: number): number {
    const native = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
    return Math.min(native, this.mobile ? 1.5 : 2);
  }

  public updateDevicePixelRatio(devicePixelRatio: number): void {
    this.maximum = this.maximumFor(devicePixelRatio);
    this.minimum = Math.min(0.9, this.maximum);
    this.ratio = this.mobile ? Math.max(this.minimum, Math.min(this.maximum, this.ratio)) : this.maximum;
    this.resetSamples();
  }

  private resetSamples(): void {
    this.averageFrameSeconds = 0;
    this.settlingSeconds = 0;
    this.slowSeconds = 0;
    this.fastSeconds = 0;
  }

  /** Returns true only when targets need resizing. Feed the raw, unclamped frame interval. */
  public observeFrame(seconds: number, active: boolean): boolean {
    // Background RAF throttling, loading and interrupted/resumed frames are not GPU load.
    if (!this.mobile || !active || !Number.isFinite(seconds) || seconds <= 0 || seconds > 0.25) {
      this.resetSamples();
      return false;
    }
    const blend = 1 - Math.exp(-seconds / 0.5);
    this.averageFrameSeconds = this.averageFrameSeconds
      ? this.averageFrameSeconds + (seconds - this.averageFrameSeconds) * blend : seconds;
    this.settlingSeconds += seconds;
    if (this.settlingSeconds < 2) return false;

    this.slowSeconds = this.averageFrameSeconds > 0.022 ? this.slowSeconds + seconds : 0;
    this.fastSeconds = this.averageFrameSeconds < 0.0175 ? this.fastSeconds + seconds : 0;
    let next = this.ratio;
    if (this.slowSeconds >= 2 && this.ratio > this.minimum) next = Math.max(this.minimum, this.ratio - 0.15);
    else if (this.fastSeconds >= 10 && this.ratio < this.maximum) next = Math.min(this.maximum, this.ratio + 0.1);
    if (next === this.ratio) return false;
    this.ratio = next === this.minimum || next === this.maximum ? next : Math.round(next * 100) / 100;
    this.slowSeconds = this.fastSeconds = 0;
    return true;
  }
}

interface RenderSurface {
  setDrawingBufferSize(width: number, height: number, pixelRatio: number): void;
  domElement: { style: { width: string; height: string } };
}
interface PostProcessingSurface {
  setSize(width: number, height: number, pixelRatio: number): void;
}

/** Change physical pixels once, keep the full CSS viewport, and synchronize every post pass. */
export function resizeRenderSurface(
  renderer: RenderSurface, postProcessing: PostProcessingSurface | undefined,
  width: number, height: number, pixelRatio: number
): void {
  renderer.setDrawingBufferSize(width, height, pixelRatio);
  renderer.domElement.style.width = `${width}px`;
  renderer.domElement.style.height = `${height}px`;
  postProcessing?.setSize(width, height, pixelRatio);
}
