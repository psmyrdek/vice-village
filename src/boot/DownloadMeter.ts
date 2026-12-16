/**
 * Counts the bytes the boot downloads, for the loading screen's "Pobrano" bar.
 *
 * Finished downloads come from Resource Timing (`encodedBodySize`: the bytes as sent, gzip
 * included, also for files answered from the HTTP cache), including the page and the bundle
 * fetched before this module ran. What is still on the way is known only for `fetch()`
 * (GLTFLoader and FileLoader go through it too): while the meter runs, `fetch` is wrapped to
 * read each response's Content-Length when its headers arrive (the response itself is passed
 * on untouched), so the total ("x / y MB") knows about a file before it finishes. Images and
 * audio elements show up only when they finish.
 *
 * `stop()` puts `fetch` back and stops observing: downloads after the boot (streamed chunks)
 * are not the loading screen's business.
 */

export interface DownloadSnapshot {
  loaded: number;
  total: number;
}

export class DownloadMeter {
  private readonly done = new Map<string, number>();
  /** Started fetches not finished yet: url → Content-Length (bytes as sent, like `encodedBodySize`). */
  private readonly inFlight = new Map<string, number>();
  private readonly observer: PerformanceObserver | null = null;
  private readonly originalFetch = window.fetch;

  constructor() {
    for (const entry of performance.getEntriesByType('navigation')) this.record(entry as PerformanceResourceTiming);
    for (const entry of performance.getEntriesByType('resource')) this.record(entry as PerformanceResourceTiming);
    if (typeof PerformanceObserver !== 'undefined') {
      this.observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) this.record(entry as PerformanceResourceTiming);
      });
      this.observer.observe({ type: 'resource', buffered: true });
    }
    const original = this.originalFetch.bind(window); // unbound, fetch throws "Illegal invocation"
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const response = await original(input, init);
      return this.track(response);
    };
  }

  snapshot(): DownloadSnapshot {
    let loaded = 0;
    let total = 0;
    for (const bytes of this.done.values()) {
      loaded += bytes;
      total += bytes;
    }
    for (const [url, expected] of this.inFlight) {
      if (!this.done.has(url)) total += expected; // else Resource Timing already has it whole
    }
    return { loaded, total };
  }

  stop(): void {
    this.observer?.disconnect();
    if (window.fetch !== this.originalFetch) window.fetch = this.originalFetch;
    this.inFlight.clear();
  }

  private record(entry: PerformanceResourceTiming): void {
    const bytes = entry.encodedBodySize || entry.transferSize || 0;
    if (bytes > 0) this.done.set(entry.name, bytes);
  }

  private track(response: Response): Response {
    const expected = Number(response.headers.get('content-length')) || 0;
    if (expected > 0 && !this.done.has(response.url)) this.inFlight.set(response.url, expected);
    return response;
  }
}
