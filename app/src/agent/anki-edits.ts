// Changes to cards already in Anki, as the person sees them before saying
// yes: each one before and after with the changed words marked, why the
// agent proposes it, what to know first, and a tick box. The engine checks
// and writes (src/sidecar/anki-edits.ts); this only draws, and says what
// came of it. No DOM and no imports but types, so the tests run it as it is.

import type { ApplyResult, EditReview, EditsReview, PutBackResult } from '../../../dist/sidecar/anki-edits.js';

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

const plural = (n: number, one: string, many = `${one}s`) => `${n === 1 ? 'one' : n} ${n === 1 ? one : many}`;

/** A field as the person reads it in a heading: tags gone, entities read, cut short. */
export function plainText(html: string, max = 90): string {
  const text = html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A card as the person knows it: its first field read as the card shows it, each cloze its answer. */
export function cardTitle(html: string): string {
  return plainText(html.replace(/\{\{c\d+::(.*?)(?:::.*?)?\}\}/gs, '$1'));
}

/**
 * `before` and `after` as one run of text, escaped, the words taken out in
 * <del> and the words put in in <ins>. Word by word, spaces kept; a field
 * long enough to make that slow is shown as all out, all in.
 */
export function wordDiff(before: string, after: string): string {
  const a = before.split(/(\s+)/).filter((t) => t !== '');
  const b = after.split(/(\s+)/).filter((t) => t !== '');
  if (a.length * b.length > 250_000) return `${before ? `<del>${esc(before)}</del>` : ''}${after ? `<ins>${esc(after)}</ins>` : ''}`;
  // The longest common run, table from the end so the walk below goes forward.
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const parts: { kind: 'same' | 'del' | 'ins'; text: string }[] = [];
  const push = (kind: 'same' | 'del' | 'ins', text: string) => {
    const last = parts.at(-1);
    if (last && last.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      push('same', a[i]!);
      i++;
      j++;
    } else if (i < a.length && (j === b.length || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) push('del', a[i++]!);
    else push('ins', b[j++]!);
  }
  return parts.map((p) => (p.kind === 'same' ? esc(p.text) : `<${p.kind}>${esc(p.text)}</${p.kind}>`)).join('');
}

/**
 * Tags as Anki will hold them: the note's own, the ones going in <del>, then
 * the new ones in <ins>. Anki keeps no order and its own spelling of a tag it
 * knows, so a tag asked for in another order or case is no change.
 */
export function tagDiff(before: string[], after: string[]): string {
  const had = new Set(before.map((t) => t.toLowerCase()));
  const keep = new Set(after.map((t) => t.toLowerCase()));
  const added = after.filter((t, i) => !had.has(t.toLowerCase()) && after.findIndex((u) => u.toLowerCase() === t.toLowerCase()) === i);
  return [...before.map((t) => (keep.has(t.toLowerCase()) ? esc(t) : `<del>${esc(t)}</del>`)), ...added.map((t) => `<ins>${esc(t)}</ins>`)].join(' ');
}

/** What the person should know before ticking it: cloze numbers in or out, and the reviews. */
export function editNotes(e: EditReview): { warnings: string[]; notes: string[] } {
  const warnings: string[] = [];
  const notes: string[] = [];
  const c = (ns: number[]) => ns.map((n) => `c${n}`).join(', ');
  if (e.clozeRemoved.length)
    warnings.push(`Takes out ${c(e.clozeRemoved)}. ${e.clozeRemoved.length === 1 ? 'Its card stays' : 'Their cards stay'} in Anki, empty and still due, until Tools › Empty Cards deletes ${e.clozeRemoved.length === 1 ? 'it' : 'them'} along with ${e.clozeRemoved.length === 1 ? 'its' : 'their'} reviews.`);
  if (e.clozeAdded.length) notes.push(`Adds ${c(e.clozeAdded)}: ${e.clozeAdded.length === 1 ? 'a new card' : `${e.clozeAdded.length} new cards`}, to learn from the start.`);
  if (e.studied > 0) notes.push(`${e.studied === e.cards ? (e.cards === 1 ? 'Its card is studied' : `All ${e.cards} of its cards are studied`) : `${e.studied} of its ${e.cards} cards are studied`}; the reviews are kept.`);
  return { warnings, notes };
}

/** Ticked when the panel opens: every edit that can go, except one that takes a cloze number out. */
export function startsTicked(e: EditReview): boolean {
  return e.problems.length === 0 && e.clozeRemoved.length === 0;
}

function renderEdit(e: EditReview): string {
  const blocked = e.problems.length > 0;
  const title = e.before ? cardTitle(Object.values(e.before.fields)[0] ?? '') || '(empty first field)' : `Note ${e.noteId}`;
  const { warnings, notes } = editNotes(e);
  const fields =
    e.before && e.after
      ? e.changed
          .map((name) =>
            name === 'tags'
              ? `<div class="ae-field"><span class="ae-name">Tags</span><div class="ae-diff">${tagDiff(e.before!.tags, e.after!.tags) || '<em>none</em>'}</div></div>`
              : `<div class="ae-field"><span class="ae-name">${esc(name)}</span><div class="ae-diff">${wordDiff(e.before!.fields[name] ?? '', e.after!.fields[name] ?? '')}</div></div>`,
          )
          .join('')
      : '';
  return `<li class="ae-edit${blocked ? ' blocked' : ''}">
    <label class="ae-head"><input type="checkbox" data-anki-note="${e.noteId}"${blocked ? ' disabled' : startsTicked(e) ? ' checked' : ''}><strong>${esc(title)}</strong></label>
    ${e.why ? `<p class="ae-why">${esc(e.why)}</p>` : ''}
    ${fields}
    ${e.problems.map((p) => `<p class="ae-problem">${esc(p)}</p>`).join('')}
    ${warnings.map((w) => `<p class="ae-warn">${esc(w)}</p>`).join('')}
    ${notes.map((n) => `<p class="ae-note">${esc(n)}</p>`).join('')}
  </li>`;
}

/** The panel: what the agent proposes, or why it cannot be shown, and the buttons. `said` is what the last button did. */
export function renderEdits(r: EditsReview, said = ''): string {
  const ready = r.edits.filter((e) => e.problems.length === 0).length;
  const lead = !r.reachable
    ? `${r.error ?? 'Anki could not be read.'} The changes wait in anki-edits.json until it is.`
    : !r.proposed
      ? r.undoable
        ? 'No changes are waiting. The last ones put into Anki can be put back.'
        : 'No changes are waiting.'
      : r.edits.length === 0
        ? 'The agent wrote anki-edits.json, but there is no change in it that can be read.'
        : `The agent proposes ${plural(r.edits.length, 'change')} to cards in ${r.deck}. A changed card keeps its reviews, and deck.json changes with it. Only the ticked ones go into Anki.`;
  const unreadable = r.unreadable.length ? `<p class="ae-problem">Left out of anki-edits.json, not readable as a change: ${esc(r.unreadable.join('; '))}.</p>` : '';
  const buttons = [
    r.reachable && ready > 0 ? '<button type="button" data-anki-apply="1">Apply ticked to Anki</button>' : '',
    r.proposed ? '<button type="button" data-anki-dismiss="1" class="quiet">Discard the proposal</button>' : '',
    r.reachable && r.undoable > 0 ? '<button type="button" data-anki-putback="1" class="quiet">Put back the last change</button>' : '',
  ].join('');
  return `<header class="bar"><span>Changes to cards in Anki</span><span class="grow"></span><button type="button" data-close="1" class="quiet">Close</button></header>
    <div class="ae-body">
      ${said ? `<p class="gate-lead ae-said">${esc(said)}</p>` : ''}
      <p class="gate-lead">${esc(lead)}</p>
      ${unreadable}
      ${r.reachable && r.edits.length ? `<ol class="ae-list">${r.edits.map(renderEdit).join('')}</ol>` : ''}
      ${buttons ? `<div class="ae-actions">${buttons}</div>` : ''}
    </div>`;
}

/** Cards a cloze number taken out left behind, said once. */
function emptiedLine(n: number): string {
  return n ? `${n === 1 ? 'One card is' : `${n} cards are`} left empty in Anki and still due; Tools › Empty Cards deletes ${n === 1 ? 'it' : 'them'}.` : '';
}

/** What Apply did, in a line. */
export function appliedLine(r: ApplyResult): string {
  const done = r.applied.length;
  const parts: string[] = [];
  if (done) parts.push(`${done === 1 ? 'One card' : `${done} cards`} changed in Anki${r.applied.every((a) => a.inDeckJson) ? ' and in deck.json' : ''}.`);
  if (done && !r.applied.every((a) => a.inDeckJson)) parts.push(`${r.applied.filter((a) => !a.inDeckJson).length} of them ${r.applied.filter((a) => !a.inDeckJson).length === 1 ? 'is' : 'are'} not in this deck's deck.json, so only Anki changed.`);
  if (r.emptied) parts.push(emptiedLine(r.emptied));
  if (r.failed.length) parts.push(`${r.failed.length === 1 ? 'One was' : `${r.failed.length} were`} not: ${r.failed.map((f) => f.reason).filter((x, i, all) => all.indexOf(x) === i).join(' ')}`);
  return parts.join(' ') || 'Nothing was changed.';
}

/** What Put back did, in a line. */
export function putBackLine(r: PutBackResult): string {
  const parts: string[] = [];
  if (r.restored) parts.push(`${r.restored === 1 ? 'One card' : `${r.restored} cards`} put back as ${r.restored === 1 ? 'it was' : 'they were'}.`);
  if (r.emptied) parts.push(emptiedLine(r.emptied));
  if (r.skipped.length) parts.push(`${r.skipped.length === 1 ? 'One was' : `${r.skipped.length} were`} not: ${r.skipped.map((s) => s.reason).filter((x, i, all) => all.indexOf(x) === i).join(' ')}`);
  return parts.join(' ') || 'There was nothing to put back.';
}
