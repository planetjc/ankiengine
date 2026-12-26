// A PDF's text and pages, in the webview. The method's first step wants the
// words of the lecture and one image per slide, and the agent used to get
// them by looking for pdftotext or pypdf on the machine -- a permission
// prompt on the first run from the website, and nothing at all on a laptop
// without them. pdf.js reads the same file here, with nothing installed --
// the desktop app's webview and the browser tab alike -- and the result goes
// beside the material through the sidecar (agent/extract.ts).

export interface TextPiece {
  str: string;
  hasEOL: boolean;
}

/** pdf.js text items to lines: a break where the item says so, runs of space collapsed, nothing trailing. */
export function pageLines(items: readonly TextPiece[]): string {
  let out = '';
  for (const it of items) {
    out += it.str;
    if (it.hasEOL) out += '\n';
  }
  return out
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** `p001` for page 1: zero-padded so a name sort is a page sort. */
export function pageStem(n: number): string {
  return `p${String(n).padStart(3, '0')}`;
}

export interface ExtractSink {
  /** One rendered page, JPEG bytes; called in page order, before `text`. */
  image(page: number, pages: number, jpeg: Uint8Array): Promise<void>;
  /** The whole text, once every page is done: a finished extraction is one with its text. */
  text(markdown: string): Promise<void>;
}

// A 16:9 slide comes out 1400×788. JPEG, not PNG: lecture slides are mostly
// photographs and diagrams, and the first live run wrote 1.1 MB PNGs -- 45 MB
// for one lecture, most of it noise the model would downscale anyway.
const MAX_WIDTH = 1400;
const MAX_SCALE = 2;
const JPEG_QUALITY = 0.85;
// pdf.js parses in a Web Worker, and a worker the browser has killed (memory,
// most often) gives no error: every promise simply never settles. Seen once
// live, as a run that sat at "page 11 of 41" for good. A deadline turns that
// into a message the user can act on.
const LOAD_DEADLINE_MS = 60_000;
const PAGE_DEADLINE_MS = 45_000;

function deadline<T>(what: string, p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not finish in ${Math.round(ms / 1000)}s — the PDF reader stopped answering; reload the tab and run extract again`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

// pdf.js draws a page in steps and, before each, asks the display for a frame
// (window.requestAnimationFrame) -- though the canvas here is never on screen.
// A webview whose window is out of sight is given no frames. Measured in a
// WKWebView, 2026-12-26: 12 pages in 0.6 s with the window in view; 0 pages in
// 20 s with it covered by another window, hidden with its app, or off screen,
// and the rest about a second after it came back. Past the page deadline that
// reads as "the PDF reader stopped answering". So while a page is drawn, a
// frame is a message to ourselves, which arrives whether or not anything is
// on screen; with that, the same three states finished in 0.5 s.
export interface FrameScope {
  requestAnimationFrame(callback: FrameRequestCallback): number;
  cancelAnimationFrame(handle: number): void;
}

const frameHolds = new WeakMap<FrameScope, { count: number; giveBack: () => void }>();

/**
 * From now until the returned function is called, `scope`'s animation frames
 * come when asked for, not from the display. Holds nest and overlap: the
 * display gets its frames back when the last one lets go, along with any
 * callback still waiting.
 */
export function framesOnDemand(scope: FrameScope = window): () => void {
  const hold = frameHolds.get(scope) ?? { count: 0, giveBack: takeFrames(scope) };
  frameHolds.set(scope, hold);
  hold.count += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    hold.count -= 1;
    if (hold.count > 0) return;
    frameHolds.delete(scope);
    hold.giveBack();
  };
}

function takeFrames(scope: FrameScope): () => void {
  const request = scope.requestAnimationFrame;
  const cancel = scope.cancelAnimationFrame;
  const channel = new MessageChannel();
  const waiting = new Map<number, FrameRequestCallback>();
  // Ours count down from -1; the display's handles are positive, so a cancel knows whose it has.
  let last = 0;
  channel.port1.onmessage = (e: MessageEvent<number>) => {
    const callback = waiting.get(e.data);
    waiting.delete(e.data);
    callback?.(performance.now());
  };
  scope.requestAnimationFrame = (callback) => {
    last -= 1;
    waiting.set(last, callback);
    channel.port2.postMessage(last);
    return last;
  };
  scope.cancelAnimationFrame = (handle) => {
    if (!waiting.delete(handle)) cancel.call(scope, handle);
  };
  return () => {
    scope.requestAnimationFrame = request;
    scope.cancelAnimationFrame = cancel;
    for (const callback of waiting.values()) request.call(scope, callback);
    waiting.clear();
    channel.port1.close();
  };
}

type PdfPage = Awaited<ReturnType<Awaited<ReturnType<typeof import('pdfjs-dist/legacy/build/pdf.mjs').getDocument>['promise']>['getPage']>>;

// Not page.getTextContent(): pdf.js 6 drains its text stream with `for await`,
// and the macOS webview (WebKit) has no async iterator on ReadableStream --
// "undefined is not a function (near '...value of readableStream...')" on
// the first extract in the app. A reader works everywhere.
async function textPieces(page: PdfPage): Promise<TextPiece[]> {
  const reader = page.streamTextContent().getReader();
  const pieces: TextPiece[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return pieces;
    for (const it of value.items) if ('str' in it) pieces.push(it as TextPiece);
  }
}

// pdf.js's legacy build is written in syntax WebKit 16.4 (macOS 13.3) was the
// first to read -- a class static block -- and missing syntax cannot be added
// the way a missing built-in can: on anything older the file does not load at
// all. Array.fromAsync arrived in that same release (and long ago in the
// Windows and Linux webviews), so its absence is the sign; asking for it costs
// nothing where pdf.js runs.
export function canReadPdfs(scope: { Array: unknown } = globalThis): boolean {
  return typeof (scope.Array as { fromAsync?: unknown }).fromAsync === 'function';
}

/** What the person is told instead of a syntax error, by where they are. */
export function tooOldForPdfs(userAgent: string): string {
  const instead = 'add the slides as images or text files instead of a PDF';
  if (/Macintosh|Mac OS X/.test(userAgent)) return `Reading a PDF needs macOS 13.3 or later, and this Mac has an older macOS. Update macOS, or ${instead}.`;
  return `Reading a PDF needs a newer browser engine than this computer has. Update the system or the browser, or ${instead}.`;
}

/** Renders every page and collects its text. Runs on the main thread (pdf.js parses in its own worker; the canvas is here). */
export async function extractPdf(name: string, data: Uint8Array, sink: ExtractSink): Promise<{ pages: number }> {
  if (!canReadPdfs()) throw new Error(tooOldForPdfs(navigator.userAgent));
  // pdf.js's legacy build, page and worker both. The default one calls
  // built-ins only WebKit 26.2 has (Map.prototype.getOrInsertComputed,
  // Math.sumPrecise), and the macOS webview's engine is the system's: on
  // Sequoia 15.4 extract died with "this.#t.getOrInsertComputed is not a
  // function". The legacy files carry those built-ins themselves. The two
  // they leave out (WebKit 17.4, macOS 14.4) are pdf-shims.ts, here for the
  // page and in pdf-worker.ts for the worker, each before pdf.js loads.
  await import('./pdf-shims.ts');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { default: workerUrl } = await import('./pdf-worker.ts?worker&url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const task = pdfjs.getDocument({ data });
  const doc = await deadline(`opening ${name}`, task.promise, LOAD_DEADLINE_MS);
  const pages = doc.numPages;
  const parts: string[] = [`# ${name}\n\nExtracted by AnkiEngine: ${pages} page${pages === 1 ? '' : 's'}. One image per page sits beside this file as ${pageStem(1)}.jpg … ${pageStem(pages)}.jpg.\n`];
  const canvas = document.createElement('canvas');
  try {
    for (let n = 1; n <= pages; n += 1) {
      const page = await deadline(`page ${n}`, doc.getPage(n), PAGE_DEADLINE_MS);
      try {
        const pieces = await deadline(`page ${n} text`, textPieces(page), PAGE_DEADLINE_MS);
        parts.push(`\n## Page ${n}\n\n${pageLines(pieces)}\n`);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(MAX_SCALE, MAX_WIDTH / base.width) });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const giveFramesBack = framesOnDemand();
        try {
          await deadline(`page ${n} image`, page.render({ canvas, viewport }).promise, PAGE_DEADLINE_MS);
        } finally {
          giveFramesBack();
        }
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(`page ${n}: the canvas gave no image`))), 'image/jpeg', JPEG_QUALITY));
        await sink.image(n, pages, new Uint8Array(await blob.arrayBuffer()));
      } finally {
        page.cleanup();
      }
    }
    await sink.text(parts.join(''));
  } finally {
    canvas.width = 0;
    await task.destroy(); // pdf.js 6: the loading task owns the worker-side document
  }
  return { pages };
}

export { toBase64 } from './bytes.ts';
