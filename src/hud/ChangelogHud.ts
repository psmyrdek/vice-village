import { assetUrl } from '../assetUrl';
import './changelog.css';

interface ChangelogRelease {
  version: string;
  items: string[];
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = className;
  e.textContent = text;
  return e;
};

const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/></svg>';

/**
 * Desktop-only versioned changelog button (below the turbo trainer button) and modal.
 * Fetches `public/changelog.json` lazily on first open so nothing is bundled or downloaded at boot.
 */
export class ChangelogHud {
  private readonly button = el('button', 'help-btn changelog-btn');
  private readonly modal = el('div', 'help-modal changelog-modal hidden');
  private readonly body = el('div', 'changelog-body');
  private loaded = false;
  private loading = false;

  constructor() {
    this.button.type = 'button';
    this.button.innerHTML = ICON;
    this.button.append(el('span', 'changelog-label', 'Zmiany'));
    this.button.title = 'Historia zmian';
    document.querySelector('.hud-top-right')!.append(this.button);

    const card = el('div', 'help-card changelog-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Historia zmian');
    const close = el('button', 'changelog-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Zamknij');
    card.append(close, el('h3', '', 'HISTORIA ZMIAN'), this.body);
    this.modal.append(card);
    document.getElementById('hud')!.append(this.modal);

    this.button.addEventListener('click', () => {
      this.button.blur(); // keep Space / Enter for driving
      this.setOpen(true);
    });
    close.addEventListener('click', () => this.setOpen(false));
    this.modal.addEventListener('click', (e) => {
      if (e.target === this.modal) this.setOpen(false);
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && this.isOpen) this.setOpen(false);
    });
  }

  public get isOpen(): boolean {
    return !this.modal.classList.contains('hidden');
  }

  public setOpen(open: boolean): void {
    this.modal.classList.toggle('hidden', !open);
    if (open && !this.loaded && !this.loading) {
      void this.load();
    }
  }

  private async load(): Promise<void> {
    this.loading = true;
    this.body.replaceChildren(el('p', 'changelog-status', 'Ładowanie…'));
    try {
      const res = await fetch(assetUrl('changelog.json'));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const releases = (await res.json()) as ChangelogRelease[];
      this.render(releases);
      this.loaded = true;
    } catch {
      this.body.replaceChildren(el('p', 'changelog-status bad', 'Nie udało się wczytać listy zmian.'));
    } finally {
      this.loading = false;
    }
  }

  private render(releases: ChangelogRelease[]): void {
    if (!Array.isArray(releases) || releases.length === 0) {
      this.body.replaceChildren(el('p', 'changelog-status', 'Brak wpisów.'));
      return;
    }
    const frag = document.createDocumentFragment();
    for (const rel of releases) {
      const section = el('section', 'changelog-release');
      section.append(el('span', 'changelog-ver', rel.version));
      const ul = el('ul', 'changelog-list');
      for (const item of rel.items) ul.append(el('li', '', item));
      section.append(ul);
      frag.append(section);
    }
    this.body.replaceChildren(frag);
  }
}
