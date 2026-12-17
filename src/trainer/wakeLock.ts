/**
 * Keeps the screen on while a trainer is paired: a phone on the bars, or a laptop nobody
 * touches for an hour, would otherwise dim and sleep mid-ride. The browser drops the lock when
 * the page is hidden, so it is asked for again when the page comes back.
 */
type Sentinel = { released: boolean; release(): Promise<void> };
type WakeLockApi = { request(type: 'screen'): Promise<Sentinel> };

let wanted = false;
let lock: Sentinel | null = null;

const api = (): WakeLockApi | undefined => (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock;

function take(): void {
  if (!wanted || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
  api()?.request('screen').then((l) => {
    lock = l;
    if (!wanted) void l.release();
  }).catch(() => { /* refused (battery saver, no permission): the screen may sleep */ });
}

document.addEventListener('visibilitychange', take);

export function keepAwake(on: boolean): void {
  if (on === wanted) return;
  wanted = on;
  if (on) take();
  else if (lock) {
    void lock.release().catch(() => undefined);
    lock = null;
  }
}
