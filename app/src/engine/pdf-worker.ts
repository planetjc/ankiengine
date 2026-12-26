// The worker pdf.js parses in: pdf.js's own worker file, after the built-ins
// it needs on older WebKit (pdf-shims.ts). pdf.js starts this as a module
// worker from the URL pdf-extract.ts gives it.
//
// What this costs: pdf.js, when it cannot start a worker at all, imports the
// worker file on the page for its export and parses there. vite drops a
// worker entry's exports (preserveEntrySignatures: false, not ours to set),
// so that way out now ends in "Setting up fake worker failed". Every webview
// the app runs in starts module workers; the one that cannot load pdf.js is
// told so before this file is asked for (canReadPdfs in pdf-extract.ts).
import './pdf-shims.ts';
import 'pdfjs-dist/legacy/build/pdf.worker.min.mjs';
