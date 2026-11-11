// Getting started: the walkthrough a first launch opens on, four pages from
// "what is this" to the first deck. It sets nothing up itself -- the agent is
// installed and chosen through the picker (the same Use as in Settings), the
// Anki line is the rail's own poll, and the files go in through the shell's
// own picker or a drop -- so what the guide says is done is what the app
// knows is done, and the guide can be left at any page and lose nothing.
//
// Why the agent page exists at all: on a fresh install Settings lists
// OpenRouter alone, and Claude sits inside "Install another agent", one row
// of forty-odd. The four here are the ones a student is likely to already
// pay for; every other agent stays in Settings.

import type { Picker } from './picker.js';

export interface GuideOptions {
  picker: Picker;
  /** The shell's way of adding files: a deck is made for them and opened. */
  addFiles(): void;
  openSettings(): void;
  /** The person is through, or skipped: back to the deck list. */
  close(): void;
}

export interface Guide {
  /** Shows the guide at a page: the one it was left at, unless told. */
  open(page?: number): void;
  /** Anki answering (true), not (false), not asked yet (null): the Anki page says which. */
  setAnki(open: boolean | null): void;
}

/** One of the agents the guide offers, and what it asks of the person. */
interface Offer {
  id: string;
  name: string;
  plan: string;
  /** What happens the first time it connects. */
  signIn: string;
}

const PICKS: Offer[] = [
  { id: 'claude-acp', name: 'Claude', plan: 'On a Claude Pro or Max plan.', signIn: 'a browser window opens to sign in to Claude' },
  { id: 'codex-acp', name: 'ChatGPT', plan: 'Codex, on a ChatGPT Plus or Pro plan.', signIn: 'a browser window opens to sign in with ChatGPT' },
  { id: 'gemini', name: 'Gemini', plan: 'Gemini CLI, with a Google account.', signIn: 'a browser window opens to sign in with Google' },
  { id: 'openrouter', name: 'OpenRouter', plan: 'Any model, paid per use, with one API key.', signIn: '' },
];

const PAGES = ['Welcome', 'Agent', 'Anki', 'First deck'] as const;

/** AnkiConnect's code on AnkiWeb (src/sidecar/anki.ts says the same). */
const ANKICONNECT = '2055492159';

/** The page the guide was left at; written whenever it is shown, so it also says the guide has been opened. */
export const GUIDE_PAGE_KEY = 'ape.guide.page';
const STORE = { page: GUIDE_PAGE_KEY };

/**
 * What a launch does about the guide. `seen` is what this window remembers:
 * null before the guide was ever shown, 'open' while it is under way,
 * 'done' once finished or skipped. `libraryEmpty` is null when the library
 * could not be read, and then nothing is decided.
 *
 * 'open' shows it; 'done' records that it is not needed (someone with a
 * deck, or with an agent chosen before there was a guide, knew the way
 * without it); 'leave' does neither.
 */
export function guideAtLaunch(seen: string | null, agentChosen: boolean, libraryEmpty: boolean | null): 'open' | 'done' | 'leave' {
  if (seen === 'done' || libraryEmpty === null) return 'leave';
  if (!libraryEmpty) return 'done';
  if (seen === null && agentChosen) return 'done';
  return 'open';
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

export function mountGuide(host: HTMLElement, opts: GuideOptions): Guide {
  const { picker } = opts;
  let page = 0;
  try {
    page = Math.min(Math.max(Number(localStorage.getItem(STORE.page)) || 0, 0), PAGES.length - 1);
  } catch {
    /* storage blocked: it starts at the start */
  }
  let anki: boolean | null = null;
  /** A choice under way from this page: Install takes minutes, and its button stays down meanwhile. */
  let choosing: string | null = null;
  let keyError = false;

  host.innerHTML = `
    <div class="guide">
      <header class="guide-head">
        <ol class="guide-steps" aria-label="Getting started"></ol>
        <button type="button" class="quiet" data-skip>Skip the guide</button>
      </header>
      <div class="guide-page"></div>
      <footer class="guide-foot"></footer>
    </div>`;
  const $ = <T extends HTMLElement>(sel: string): T => host.querySelector<T>(sel)!;
  const steps = $<HTMLOListElement>('.guide-steps');
  const body = $<HTMLElement>('.guide-page');
  const foot = $<HTMLElement>('.guide-foot');

  const chosen = (): string | null => picker.current().chosen;

  function go(to: number): void {
    page = Math.min(Math.max(to, 0), PAGES.length - 1);
    try {
      localStorage.setItem(STORE.page, String(page));
    } catch {
      /* it just forgets the page */
    }
    render();
    host.scrollTop = 0;
    body.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  }

  /** Whether a page's work is done, for the marks along the top. */
  function done(i: number): boolean {
    if (i === 1) return !!chosen();
    if (i === 2) return anki === true;
    return i < page;
  }

  function renderSteps(): void {
    steps.innerHTML = PAGES.map((name, i) => {
      const state = i === page ? ' on' : done(i) ? ' done' : '';
      return `<li class="gstep${state}"><button type="button" data-page="${i}"${i === page ? ' aria-current="step"' : ''}><span class="gnum">${i + 1}</span>${esc(name)}</button></li>`;
    }).join('');
  }

  // ---- the pages ---------------------------------------------------------------
  function welcome(): string {
    return `
      <h2 tabindex="-1">Lecture files in, Anki cards out</h2>
      <p class="guide-lede">AnkiEngine hands lecture material to an AI agent running on this computer. The agent lists every fact, plans the cards and writes them, stopping for a read at each review; the finished deck goes into Anki.</p>
      <h3>What it takes</h3>
      <ul class="guide-needs">
        <li><strong>An AI agent.</strong> Claude, ChatGPT or Gemini on a plan already paid for, or an OpenRouter key paid per use.</li>
        <li><strong>Anki</strong>, with the AnkiConnect add-on to send cards straight in. Optional: an .apkg file to import works too.</li>
        <li><strong>Lecture files.</strong> PDFs, slides, documents, notes, transcripts.</li>
      </ul>
      <p class="hint">Setting up takes a few minutes, once. The guide is in Settings if it is wanted again.</p>`;
  }

  function agentCard(p: Offer): string {
    const info = picker.find(p.id);
    const isChosen = chosen() === p.id;
    const lines = picker.progressOf(p.id);
    const busy = choosing === p.id || !!lines;
    let action: string;
    if (!info) action = `<span class="hint">Not in the agent list right now — see Settings.</span>`;
    else if (busy) action = `<span class="gbusy" aria-live="polite"><span class="gspin" aria-hidden="true"></span>${esc(info.installed || info.kind === 'api' ? 'Setting up…' : 'Installing — a few minutes on a slow connection…')}</span>`;
    else if (isChosen) action = `<span class="gchosen">Chosen</span>`;
    else if (info.kind === 'api')
      action = `<input type="password" data-key placeholder="sk-or-…" aria-label="OpenRouter API key" autocomplete="off"${keyError ? ' aria-invalid="true"' : ''}><button type="button" data-choose="${esc(p.id)}">Use</button>`;
    else if (info.installed) action = `<button type="button" data-choose="${esc(p.id)}">Use</button>`;
    else if (info.installable) action = `<button type="button" data-choose="${esc(p.id)}">Install and use</button>`;
    else action = `<span class="hint">Cannot be installed from here yet.</span>`;
    const log = lines?.length ? `<pre class="plog">${esc(lines.slice(-3).join('\n'))}</pre>` : '';
    return `<li class="gagent${isChosen ? ' on' : ''}" data-id="${esc(p.id)}">
      <div class="gagent-text"><strong>${esc(p.name)}</strong><span>${esc(p.plan)}</span></div>
      <div class="gagent-act">${action}</div>${log}</li>`;
  }

  function agentPage(): string {
    const id = chosen();
    const pick = PICKS.find((p) => p.id === id);
    const name = id ? (picker.nameOf(id) ?? pick?.name ?? id) : null;
    const said = !id
      ? ''
      : pick?.id === 'openrouter'
        ? `<p class="guide-ok"><span class="gtick" aria-hidden="true"></span><span><strong>${esc(name!)}</strong> is the agent. It connects with the key when the first deck opens; the model is picked in the chat there.</span></p>`
        : `<p class="guide-ok"><span class="gtick" aria-hidden="true"></span><span><strong>${esc(name!)}</strong> is the agent. It connects when the first deck opens. The first time, ${esc(pick?.signIn ?? 'it may ask to sign in')}: the dot at the bottom left turns amber until then, and Settings has the sign-in button.</span></p>`;
    return `
      <h2 tabindex="-1">Choose the agent</h2>
      <p class="guide-lede">The agent does the reading and writing, on a plan already paid for. It is installed inside this app, not across the computer, and runs in each deck's own folder.</p>
      <ul class="gagents">${PICKS.map(agentCard).join('')}</ul>
      ${keyError ? '<p class="hint gerr" role="alert">Paste an OpenRouter key first — it starts with sk-or-.</p>' : ''}
      ${said}
      <p class="hint">Another agent — Cursor, Copilot, OpenCode and dozens more — is in <button type="button" class="link" data-settings>Settings</button>.</p>`;
  }

  function ankiPage(): string {
    const line =
      anki === true
        ? `<p class="guide-ok"><span class="gtick" aria-hidden="true"></span><span><strong>Anki is open and answering.</strong> Cards can go straight in.</span></p>`
        : `<p class="guide-wait" aria-live="polite"><span class="gdot" aria-hidden="true"></span><span>${anki === null ? 'Looking for Anki…' : 'Waiting for Anki. This line turns green once it is open with the add-on; it checks every few seconds.'}</span></p>`;
    return `
      <h2 tabindex="-1">Connect Anki</h2>
      <p class="guide-lede">Cards go straight into Anki through the AnkiConnect add-on. In Anki, once:</p>
      <ol class="guide-how">
        <li>Open <strong>Tools › Add-ons</strong>, then <strong>Get Add-ons…</strong></li>
        <li>Paste the code <code class="gcode">${ANKICONNECT}</code> <button type="button" class="quiet gcopy" data-copy>Copy</button> and press OK.</li>
        <li>Restart Anki. Leave it open while sending cards.</li>
      </ol>
      ${line}
      <p class="hint">No Anki on this computer yet? It is free from apps.ankiweb.net. Or skip this page: the last step can also export an .apkg file, to double-click or to share.</p>`;
  }

  function deckPage(): string {
    return `
      <h2 tabindex="-1">Make the first deck</h2>
      <div class="gdrop">
        <p><strong>Drop lecture files here</strong> — or anywhere on this window.</p>
        <button type="button" data-files>Choose files</button>
      </div>
      <p class="hint">One lecture per deck works best. The deck is named after the first file; rename it in the left rail any time. Two colons make a folder: <code>Anatomy::Lecture 3</code>.</p>
      <h3>Then the yellow bar takes over</h3>
      <p class="guide-lede">It sits at the top of the deck and runs one step at a time, saying what each does before it starts.</p>
      <ol class="guide-flow">
        <li><strong>extract</strong><span>The agent lists every fact in the material, with where it came from.</span></li>
        <li><strong>inventory review</strong><span>Read the list. Anything missing or wrong, tell the agent in the chat below it.</span></li>
        <li><strong>organize</strong><span>The agent plans the cards: which ones, in what order.</span></li>
        <li><strong>plan review</strong><span>Read the plan.</span></li>
        <li><strong>cards</strong><span>The agent writes the deck, and the app checks its shape.</span></li>
        <li><strong>deck preview</strong><span>Every card as Anki shows it. Flag any that is wrong.</span></li>
        <li><strong>audit</strong><span>A fresh session that wrote none of the cards reads them all; its findings and the flags are ruled on and fixed.</span></li>
        <li><strong>deliver</strong><span>Send to Anki, or export an .apkg.</span></li>
      </ol>
      <p class="hint"><strong>Run to audit</strong> on the bar does extract through audit in a row, without stopping. Studying for a class with exams? The <strong>School</strong> switch at the top of the rail keeps each class's syllabus and exam dates.</p>`;
  }

  function renderFoot(): void {
    const last = page === PAGES.length - 1;
    const next = page === 0 ? 'Start' : page === 1 && !chosen() ? 'Skip for now' : page === 2 && anki !== true ? 'Skip for now' : 'Next';
    foot.innerHTML = `${page > 0 ? '<button type="button" class="quiet" data-back>Back</button>' : ''}<span class="grow"></span>${
      last ? '<button type="button" class="quiet" data-skip>Close the guide</button>' : `<button type="button" data-next${next === 'Skip for now' ? ' class="quiet"' : ''}>${next}</button>`
    }`;
  }

  function render(): void {
    // A key being typed survives a redraw (an install's progress lands every few lines).
    const typed = body.querySelector<HTMLInputElement>('input[data-key]');
    const kept = typed?.value ?? '';
    const focused = typed !== null && host.ownerDocument.activeElement === typed;
    renderSteps();
    body.innerHTML = [welcome, agentPage, ankiPage, deckPage][page]!();
    const input = body.querySelector<HTMLInputElement>('input[data-key]');
    if (input && kept) input.value = kept;
    if (input && focused) input.focus();
    renderFoot();
  }

  async function choose(id: string): Promise<void> {
    let key: string | undefined;
    if (picker.find(id)?.kind === 'api') {
      key = body.querySelector<HTMLInputElement>('input[data-key]')?.value.trim() ?? '';
      keyError = !key;
      if (keyError) return render();
    }
    choosing = id;
    render();
    try {
      await picker.choose(id, key);
    } finally {
      choosing = null;
      render();
    }
  }

  function copyCode(button: HTMLButtonElement): void {
    const copied = (): void => {
      button.textContent = 'Copied';
      setTimeout(() => (button.textContent = 'Copy'), 1500);
    };
    navigator.clipboard.writeText(ANKICONNECT).then(copied, () => {
      // A webview may refuse the clipboard: the older way, and failing that the code is left selected for ⌘C.
      const code = body.querySelector('.gcode');
      if (!code) return;
      const range = document.createRange();
      range.selectNodeContents(code);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      if (document.execCommand('copy')) copied();
      else button.textContent = `Selected — press ${/Mac/.test(navigator.platform) ? '⌘C' : 'Ctrl+C'}`;
    });
  }

  host.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!b) return;
    if (b.dataset.page !== undefined) go(Number(b.dataset.page));
    else if (b.hasAttribute('data-next')) go(page + 1);
    else if (b.hasAttribute('data-back')) go(page - 1);
    else if (b.hasAttribute('data-skip')) opts.close();
    else if (b.dataset.choose) void choose(b.dataset.choose);
    else if (b.hasAttribute('data-settings')) opts.openSettings();
    else if (b.hasAttribute('data-copy')) copyCode(b);
    else if (b.hasAttribute('data-files')) opts.addFiles();
  });
  host.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (e.key === 'Enter' && t.matches('input[data-key]')) {
      e.preventDefault();
      void choose('openrouter');
    }
  });
  host.addEventListener('input', (e) => {
    if (keyError && (e.target as HTMLElement).matches('input[data-key]')) {
      keyError = false;
      body.querySelector('.gerr')?.remove();
      body.querySelector('input[data-key]')?.removeAttribute('aria-invalid');
    }
  });

  // The agent list, an install's progress, a choice: the agent page follows.
  picker.onChange(() => {
    if (!host.hidden && page === 1) render();
    else if (!host.hidden) renderSteps();
  });

  render();

  return {
    open(at) {
      if (at !== undefined) page = at;
      go(page);
    },
    setAnki(open) {
      if (open === anki) return;
      anki = open;
      if (host.hidden) return;
      if (page === 2) render();
      else renderSteps();
    },
  };
}
