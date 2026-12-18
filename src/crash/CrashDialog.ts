import { recordGameCrash } from './ErrorMonitoring';

/**
 * What the player sees when the game cannot go on: a dialog that says so, saves a picture
 * of the last frame with the error written on it, and restarts the game. Without it a
 * crash is a frozen or black screen with no way out but closing the tab.
 *
 * Self-contained on purpose (own markup, own styles, no HUD or game imports): it has to
 * work when the thing that broke is the HUD, the renderer or the boot sequence itself.
 */
import { noteGraphicsLost } from '../quality';

export interface CrashContext {
  /** Last frame as an image URL, taken the moment the crash is reported; null if it cannot be drawn. */
  captureFrame?: () => string | null;
  /** A few lines of game state for the picture (where, in what, when). Nothing about the player. */
  describe?: () => string[];
  /** Called once, when the dialog opens: stop sound, release inputs. */
  onCrash?: (kind: CrashKind) => void;
  graphicsState?: () => { phase: 'boot' | 'play'; tier: string; recentlyResized: boolean; pixelRatio: number; megapixels: number };
  restoreGraphics?: () => void;
}

export type CrashKind = 'frame' | 'boot' | 'graphics' | 'unsupported';

const TEXT: Record<CrashKind, string> = {
  frame: 'Gra się zatrzymała przez błąd.',
  boot: 'Gry nie udało się uruchomić.',
  graphics: 'Przeglądarka przerwała wyświetlanie gry.',
  unsupported: 'Ta przeglądarka nie udostępnia grafiki 3D (WebGL 2), której gra potrzebuje.',
};

/** three.js throws this when the browser gives no WebGL 2 context: no restart will change that. */
const isMissingWebGL = (error: unknown): boolean =>
  error instanceof Error && /^Error creating WebGL context/.test(error.message);

const STYLE = `
#vv-crash { position: fixed; inset: 0; z-index: 2147483000; display: grid; place-items: center; padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left)); background: #040c16d9; font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; color: #f4f8ff; }
#vv-crash .vv-crash-card { width: min(420px, 100%); max-height: 100%; overflow-y: auto; padding: 22px; border-radius: 24px; background: #101f30; border: 1px solid #ffffff25; box-shadow: 0 20px 70px #000a; }
#vv-crash h2 { margin: 0 0 8px; font-size: 20px; letter-spacing: -.02em; }
#vv-crash p { margin: 0 0 14px; font-size: 14px; line-height: 1.55; color: #c5d4e3; }
#vv-crash pre { margin: 0 0 18px; padding: 10px 12px; max-height: 96px; overflow: auto; border-radius: 12px; background: #07111c; color: #ffb4a8; font: 11px/1.5 ui-monospace, Menlo, monospace; white-space: pre-wrap; word-break: break-word; }
#vv-crash .vv-crash-actions { display: flex; flex-wrap: wrap; gap: 10px; }
#vv-crash button { flex: 1 1 150px; min-height: 48px; padding: 12px 16px; border-radius: 15px; border: 1px solid #ffffff30; background: #ffffff10; color: inherit; font: inherit; font-size: 14px; font-weight: 700; cursor: pointer; -webkit-tap-highlight-color: transparent; }
#vv-crash button.primary { background: #d4ff91; border-color: #e8ffc5; color: #18251a; }
#vv-crash button:focus-visible { outline: 3px solid #bdfb72; outline-offset: 3px; }
#vv-crash button:disabled { opacity: .6; cursor: default; }
#vv-crash .vv-crash-note { margin: 12px 0 0; min-height: 1.4em; font-size: 12px; color: #a7bacd; }
`;

let context: CrashContext = {};
let crashed = false;
let dismissGraphics: (() => void) | undefined;

/** True once a crash has been reported: the frame loop stops asking for frames. */
export function hasCrashed(): boolean {
  return crashed;
}

const errorText = (error: unknown): string => {
  if (error instanceof Error) return error.stack && error.stack.includes(error.message) ? error.stack : `${error.name}: ${error.message}\n${error.stack ?? ''}`;
  return typeof error === 'string' ? error : JSON.stringify(error) ?? String(error);
};

/** Three registers its own restoration listener first and rebuilds the renderer. */
export function installCrashHandler(canvas: HTMLCanvasElement, ctx: CrashContext): void {
  context = ctx;
  let restored = false;
  canvas.addEventListener('webglcontextlost', (event) => {
    restored = false;
    event.preventDefault();
    noteGraphicsLost();
    reportCrash('graphics', new Error('WebGL context lost'));
  });

  // Do not allocate GPU resources in a background tab.
  const resume = () => {
    if (!restored || document.hidden || !dismissGraphics || !ctx.restoreGraphics) return;
    restored = false;
    try {
      ctx.restoreGraphics();
      dismissGraphics();
      crashed = false;
    } catch (error) {
      // The original dialog and manual restart must still work.
      console.error('[graphics:restore]', error);
      recordGameCrash('graphics', error);
    }
    dismissGraphics = undefined;
  };
  canvas.addEventListener('webglcontextrestored', () => {
    restored = !!dismissGraphics;
    resume();
  });
  document.addEventListener('visibilitychange', resume);
}

/** Opens the crash dialog (once; later reports are logged only). */
export function reportCrash(reported: CrashKind, error: unknown): void {
  const kind: CrashKind = reported === 'boot' && isMissingWebGL(error) ? 'unsupported' : reported;
  console.error(`[crash:${kind}]`, error);
  if (crashed) return;
  crashed = true;
  const graphics = kind === 'graphics' ? context.graphicsState?.() : undefined;
  recordGameCrash(kind, error, graphics && {
    graphics_phase: graphics.phase,
    graphics_tier: graphics.tier,
    graphics_hidden: String(document.hidden),
    graphics_recent_resize: String(graphics.recentlyResized),
    graphics_dpr: graphics.pixelRatio.toFixed(2),
    graphics_mpx: graphics.megapixels.toFixed(1),
  });

  // Take the picture first: after this task the drawing buffer is cleared
  let frameUrl: string | null = null;
  let lines: string[] = [];
  try {
    frameUrl = kind === 'graphics' ? null : context.captureFrame?.() ?? null;
  } catch {
    frameUrl = null;
  }
  try {
    lines = context.describe?.() ?? [];
  } catch {
    lines = [];
  }
  try {
    context.onCrash?.(kind);
  } catch (err) {
    console.error(err);
  }

  const message = errorText(error);
  const when = new Date();

  const style = document.createElement('style');
  style.textContent = STYLE;
  document.head.append(style);

  const root = document.createElement('div');
  root.id = 'vv-crash';
  root.setAttribute('role', 'alertdialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'vv-crash-title');
  const card = document.createElement('div');
  card.className = 'vv-crash-card';
  const title = document.createElement('h2');
  title.id = 'vv-crash-title';
  title.textContent = 'Coś poszło nie tak';
  const text = document.createElement('p');
  text.textContent = kind === 'unsupported'
    ? `${TEXT[kind]} Włącz akcelerację sprzętową w ustawieniach przeglądarki albo otwórz grę w innej przeglądarce.`
    : `${TEXT[kind]} Zrób zrzut, żeby pokazać, co się stało, i uruchom grę ponownie.`;
  const details = document.createElement('pre');
  details.textContent = message.split('\n').slice(0, 6).join('\n');
  const actions = document.createElement('div');
  actions.className = 'vv-crash-actions';
  const shotBtn = document.createElement('button');
  shotBtn.type = 'button';
  shotBtn.textContent = 'Zrób zrzut';
  const restartBtn = document.createElement('button');
  restartBtn.type = 'button';
  restartBtn.className = 'primary';
  restartBtn.textContent = 'Uruchom ponownie';
  const note = document.createElement('p');
  note.className = 'vv-crash-note';
  note.setAttribute('aria-live', 'polite');
  actions.append(shotBtn, restartBtn);
  card.append(title, text, details, actions, note);
  root.append(card);
  document.body.append(root);
  restartBtn.focus();
  if (graphics?.phase === 'play' && context.restoreGraphics) {
    title.textContent = 'Przerwa w wyświetlaniu gry';
    text.textContent = 'Gra wznowi się po przywróceniu grafiki. Jeśli to nie nastąpi, uruchom ją ponownie.';
    dismissGraphics = () => {
      root.remove();
      style.remove();
    };
  }

  restartBtn.addEventListener('click', () => location.reload());
  shotBtn.addEventListener('click', () => {
    shotBtn.disabled = true;
    note.textContent = 'Przygotowuję zrzut…';
    saveShot(frameUrl, message, lines, when).then(
      (saved) => {
        note.textContent = saved ? 'Zrzut gotowy.' : '';
        shotBtn.disabled = false;
      },
      (err: unknown) => {
        console.error(err);
        note.textContent = 'Nie udało się zapisać zrzutu.';
        shotBtn.disabled = false;
      }
    );
  });
  // Keep the keyboard inside the dialog; the game behind it no longer listens anyway
  root.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key !== 'Tab') return;
    event.preventDefault();
    (document.activeElement === restartBtn ? shotBtn : restartBtn).focus();
  });
}

const loadImage = (url: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('crash frame could not be decoded'));
    img.src = url;
  });

/** The last frame with the error and the game state written under it, as a PNG. */
export async function buildCrashShot(frameUrl: string | null, message: string, lines: string[], when: Date): Promise<Blob> {
  const frame = frameUrl ? await loadImage(frameUrl).catch(() => null) : null;
  const width = frame?.width ?? 1170;
  const frameHeight = frame?.height ?? Math.round(width * 0.5);
  const font = Math.max(14, Math.round(width / 44));
  const pad = Math.round(font * 1.2);
  const text = [
    `Vice Village — ${when.toLocaleString('pl-PL')}`,
    ...lines,
    ...message.split('\n').slice(0, 8).map((l) => l.trim()).filter(Boolean),
    navigator.userAgent,
  ];

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas is not available');
  // Wrap to the picture's width before sizing the text band
  ctx.font = `${font}px ui-monospace, Menlo, monospace`;
  const wrapped: string[] = [];
  for (const line of text) {
    let rest = line;
    while (rest.length > 0) {
      let take = rest.length;
      while (take > 8 && ctx.measureText(rest.slice(0, take)).width > width - pad * 2) take = Math.floor(take * 0.9);
      wrapped.push(rest.slice(0, take));
      rest = rest.slice(take);
    }
  }
  const band = pad * 2 + wrapped.length * Math.round(font * 1.45);
  canvas.width = width;
  canvas.height = frameHeight + band;
  ctx.fillStyle = '#07111c';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (frame) ctx.drawImage(frame, 0, 0);
  else {
    ctx.fillStyle = '#5f7389';
    ctx.font = `${font * 1.4}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('brak obrazu z gry', width / 2, frameHeight / 2);
    ctx.textAlign = 'left';
  }
  ctx.font = `${font}px ui-monospace, Menlo, monospace`;
  ctx.textBaseline = 'top';
  wrapped.forEach((line, i) => {
    ctx.fillStyle = i === 0 ? '#d4ff91' : '#dbe7f3';
    ctx.fillText(line, pad, frameHeight + pad + i * Math.round(font * 1.45));
  });
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('crash shot could not be encoded'))), 'image/png'));
}

/** Share sheet on phones (save to Photos, send on), a plain download elsewhere. False: the player backed out. */
async function saveShot(frameUrl: string | null, message: string, lines: string[], when: Date): Promise<boolean> {
  const blob = await buildCrashShot(frameUrl, message, lines, when);
  const stamp = when.toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const file = new File([blob], `vice-village-awaria-${stamp}.png`, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Vice Village' });
      return true;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return false;
      // The share sheet refused: fall through to a download
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  return true;
}
