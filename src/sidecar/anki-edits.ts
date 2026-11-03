// Changing cards already in Anki: the agent proposes, the person picks, the
// engine writes. The one place the app changes a note that is in the
// collection; anki.ts only reads and adds.
//
//   anki/deckCards   every note in a deck, in full: id, fields, tags, how
//                    many of its cards are studied. Reads only.
//   anki/snapshot    that read, written beside the material as
//                    .anki-cards.json for the agent to read -- the ids it
//                    proposes by, and what it saw.
//   anki/edits       the agent's anki-edits.json checked against Anki as it
//                    is now, each edit with its before and after, what stops
//                    it and what to know first. Reads only.
//   anki/applyEdits  the ones the person ticked, written with AnkiConnect's
//                    updateNote, read back, and deck.json changed with them.
//   anki/putBack     the last applied batch, undone.
//
// AnkiConnect's own code decides four things here (2055492159/__init__.py),
// each seen in Anki 26.5 with the add-on on 2026-11-03. updateNote saves
// with skip_undo_entry, so Anki's Undo cannot take an edit back and the old
// version is kept here, in .ape-anki-undo.json, before anything is written.
// A field name the note does not have is skipped without an error, so every
// name is checked first. Tags go in one at a time through Anki's own
// tagging, which sorts them and spells each the way the collection already
// does ("aetest" comes back "AeTest"), so tags are compared as a set, any
// case, and deck.json and the undo get what Anki holds. And a note shown in
// the Browse window takes the write and reads back changed, then gets its
// old text back from the window's editor as soon as the selection moves on:
// so a note selected there is not written, and every write is read back.
// An Edit window opened from review is not something AnkiConnect can see.
//
// Anki 26.5: a reworded note keeps every card's reviews; a cloze number
// added is a new card; one taken out leaves its card in place, empty and
// still due, until Tools > Empty Cards deletes it with its reviews. That
// edit is flagged and starts unticked, and the result counts the cards left
// empty -- as Put back does when it takes out a number an edit added.
//
// deck.json is changed with Anki, matched by the note's first field as it
// was: left behind, the next Send to Anki would find the old wording missing
// from Anki and add it back as a second card.

import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { InvalidParams, type MethodHandler } from './methods.js';
import { ANKI_CONNECT_URL, NOT_OPEN, ankiStatus, deckQuery, invoke, reading, type AnkiRead } from './anki.js';

/** What the agent reads: the deck's notes in Anki, as they were when it was asked. A dotfile, so never listed as material. */
export const SNAPSHOT = '.anki-cards.json';
/** What the agent writes: the changes it proposes. */
export const EDITS = 'anki-edits.json';
/** What was there before each applied batch, newest last. */
export const UNDO = '.ape-anki-undo.json';

/** A note's content: its fields in the note type's order, and its tags. */
export interface NoteContent {
  fields: Record<string, string>;
  tags: string[];
}

/** A note in Anki, in full. */
export interface AnkiNoteFull extends NoteContent {
  noteId: number;
  modelName: string;
  /** Anki's last-changed time, in seconds. */
  mod: number;
  /** How many cards it makes, and how many of those have been studied. */
  cards: number;
  studied: number;
}

export interface AnkiDeckCards extends AnkiRead {
  /** As Anki spells it, when it has the deck; else as asked. */
  deck: string;
  exists: boolean;
  /** Oldest first: a note's id is when it was made. */
  notes: AnkiNoteFull[];
}

export interface SnapshotResult extends AnkiRead {
  deck: string;
  exists: boolean;
  total: number;
  /** The file written, or null when there was nothing to write and any old one is gone. */
  path: string | null;
}

/** One proposed edit, checked against Anki as it is now. */
export interface EditReview {
  noteId: number;
  /** The agent's reason, in its words. */
  why: string;
  /** In Anki now; null when Anki has no such note. */
  before: NoteContent | null;
  /** What Anki would hold after it; null when the edit cannot be read. */
  after: NoteContent | null;
  /** Field names that change, then "tags" when they do. */
  changed: string[];
  cards: number;
  studied: number;
  /** Why it cannot be applied. Empty when it can. */
  problems: string[];
  /** Cloze numbers it takes out: each one's card stays in Anki, blank, with its reviews. */
  clozeRemoved: number[];
  /** Cloze numbers it adds: each one a new card. */
  clozeAdded: number[];
}

export interface EditsReview extends AnkiRead {
  deck: string;
  /** Whether the agent has written anki-edits.json. */
  proposed: boolean;
  edits: EditReview[];
  /** Entries in anki-edits.json that are not an edit at all, by their place in it, from 1. */
  unreadable: string[];
  /** Applied batches Put back can still undo. */
  undoable: number;
}

export interface ApplyResult {
  applied: { noteId: number; inDeckJson: boolean }[];
  failed: { noteId: number; reason: string }[];
  undoable: number;
  /** Cards left in Anki empty, and still due, by a cloze number taken out: Tools > Empty Cards deletes them. */
  emptied: number;
}

export interface PutBackResult {
  restored: number;
  skipped: { noteId: number; reason: string }[];
  undoable: number;
  /** Cards an edit made, left empty now that its cloze number is gone again. */
  emptied: number;
}

interface UndoEntry {
  noteId: number;
  before: NoteContent;
  after: NoteContent;
  /** What changed: only these are put back. */
  changed: string[];
}

interface UndoBatch {
  at: string;
  deck: string;
  edits: UndoEntry[];
}

interface RawInfo {
  noteId?: number;
  modelName?: string;
  tags?: string[];
  fields?: Record<string, { value: string; order: number }>;
  mod?: number;
  cards?: number[];
}

const NOT_SHOWN = 'The agent was not shown this note: it is not in the cards it was given.';
const CHANGED_SINCE = 'Changed in Anki since the agent read it. Ask again, so the edit starts from what is there now.';
const NOT_TAKEN = 'Anki did not keep the change: reading the card back shows something else.';
const IN_BROWSE = "This card is selected in Anki's Browse window, which puts its old text back as soon as the selection moves. Select another card there, or close the window, and try again.";

// ---- reading -------------------------------------------------------------------------

/** Anki's text is NFC (its normalize setting is on by default), so a string sent may come back composed. */
const same = (a: string, b: string) => a.normalize('NFC') === b.normalize('NFC');

/** Tags as Anki holds them: in no order, any case. It sorts a note's tags and spells each as the collection already does. */
function sameTags(a: string[], b: string[]): boolean {
  const set = (tags: string[]) => [...new Set(tags.map((t) => t.normalize('NFC').toLowerCase()))].sort();
  const x = set(a);
  const y = set(b);
  return x.length === y.length && x.every((t, i) => t === y[i]);
}

function sameContent(a: NoteContent, b: NoteContent, only?: string[]): boolean {
  const names = only ?? [...new Set([...Object.keys(a.fields), ...Object.keys(b.fields), 'tags'])];
  return names.every((n) => (n === 'tags' ? sameTags(a.tags, b.tags) : same(a.fields[n] ?? '', b.fields[n] ?? '')));
}

/** A note's content as notesInfo gives it. */
const held = (n: RawInfo): NoteContent => ({ fields: ordered(n.fields), tags: [...(n.tags ?? [])] });

/** Cards a change from `from` to `to` leaves empty: one per cloze number it takes out. */
const emptiedBy = (from: NoteContent, to: NoteContent) => {
  const will = clozeNumbers(to.fields);
  return [...clozeNumbers(from.fields)].filter((n) => !will.has(n)).length;
};

/** The notes selected in Anki's Browse window, whose editor would put a note's old text back. None when it is closed. */
async function inBrowse(url: string): Promise<Set<number>> {
  try {
    return new Set(await invoke<number[]>(url, 'guiSelectedNotes'));
  } catch {
    return new Set();
  }
}

/** Fields in the note type's order, as notesInfo gives them with an order each. */
function ordered(fields: RawInfo['fields']): Record<string, string> {
  return Object.fromEntries(Object.entries(fields ?? {}).sort((a, b) => a[1].order - b[1].order).map(([name, f]) => [name, f.value]));
}

async function notesInfo(url: string, ids: number[]): Promise<Map<number, RawInfo>> {
  const out = new Map<number, RawInfo>();
  for (let i = 0; i < ids.length; i += 500) {
    const batch = ids.slice(i, i + 500);
    const info = await invoke<RawInfo[]>(url, 'notesInfo', { notes: batch });
    info.forEach((n, k) => {
      if (n && typeof n.noteId === 'number') out.set(batch[k]!, n);
    });
  }
  return out;
}

/** Anki's spelling of `deck`, any case, or undefined when it has no such deck. */
async function named(url: string, deck: string): Promise<string | undefined> {
  return (await invoke<string[]>(url, 'deckNames')).find((d) => d.toLowerCase() === deck.toLowerCase());
}

function full(id: number, n: RawInfo, studiedCards: Set<number>): AnkiNoteFull {
  const cards = n.cards ?? [];
  return { noteId: id, modelName: n.modelName ?? '', fields: ordered(n.fields), tags: [...(n.tags ?? [])], mod: n.mod ?? 0, cards: cards.length, studied: cards.filter((c) => studiedCards.has(c)).length };
}

/** Every note in `deck` and its subdecks, in full, oldest first. */
export function deckCards(deck: string, url = ANKI_CONNECT_URL): Promise<AnkiDeckCards> {
  const blank = { deck, exists: false, notes: [] as AnkiNoteFull[] };
  return reading(blank, async () => {
    const name = await named(url, deck);
    if (name === undefined) return blank;
    const q = deckQuery(name);
    const ids = (await invoke<number[]>(url, 'findNotes', { query: q })).sort((a, b) => a - b);
    const studied = new Set(await invoke<number[]>(url, 'findCards', { query: `${q} -is:new` }));
    const info = await notesInfo(url, ids);
    return { deck: name, exists: true, notes: ids.flatMap((id) => (info.has(id) ? [full(id, info.get(id)!, studied)] : [])) };
  });
}

/** The deck as the agent is given it, beside the material. Anki closed, or no such deck: any old file goes, so nothing stale is read as current. */
export async function snapshot(dir: string, deck: string, url = ANKI_CONNECT_URL): Promise<SnapshotResult> {
  const r = await deckCards(deck, url);
  const path = join(dir, SNAPSHOT);
  if (!r.reachable || !r.exists) {
    rmSync(path, { force: true });
    return { reachable: r.reachable, error: r.error, deck: r.deck, exists: r.exists, total: 0, path: null };
  }
  const body = {
    about: `The notes in the Anki deck ${r.deck} and its subdecks, read from Anki at the time given. Written by the AnkiEngine app; changing this file changes nothing in Anki.`,
    deck: r.deck,
    readAt: new Date().toISOString(),
    notes: r.notes,
  };
  writeFileSync(path, JSON.stringify(body, null, 2) + '\n');
  return { reachable: true, error: null, deck: r.deck, exists: true, total: r.notes.length, path };
}

function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function readSnapshot(dir: string): Map<number, AnkiNoteFull> {
  const data = readJsonFile(join(dir, SNAPSHOT)) as { notes?: AnkiNoteFull[] } | undefined;
  return new Map((Array.isArray(data?.notes) ? data!.notes : []).filter((n) => typeof n?.noteId === 'number').map((n) => [n.noteId, n]));
}

// ---- the agent's proposal ------------------------------------------------------------

interface Proposed {
  noteId: number;
  fields?: Record<string, string>;
  tags?: string[];
  why: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** anki-edits.json as the agent wrote it: `{"edits": [...]}` or the bare list. Null when there is no file. */
export function readProposal(dir: string): { edits: Proposed[]; unreadable: string[] } | null {
  const path = join(dir, EDITS);
  if (!existsSync(path)) return null;
  const data = readJsonFile(path);
  const list = Array.isArray(data) ? data : isObject(data) && Array.isArray(data.edits) ? data.edits : null;
  if (list === null) return { edits: [], unreadable: [`${EDITS} is not a list of edits`] };
  const edits: Proposed[] = [];
  const unreadable: string[] = [];
  list.forEach((e, i) => {
    const id = isObject(e) ? (e.noteId ?? e.id) : undefined;
    const fields = isObject(e) ? e.fields : undefined;
    const tags = isObject(e) ? e.tags : undefined;
    const okFields = fields === undefined || (isObject(fields) && Object.values(fields).every((v) => typeof v === 'string'));
    const okTags = tags === undefined || (Array.isArray(tags) && tags.every((t) => typeof t === 'string' && t.trim() !== '' && !/\s/.test(t)));
    if (typeof id !== 'number' || !Number.isInteger(id) || !okFields || !okTags || (fields === undefined && tags === undefined)) {
      unreadable.push(`entry ${i + 1}: ${typeof id !== 'number' ? 'no noteId' : !okFields ? 'fields must be names and text' : !okTags ? 'tags must be a list of words without spaces' : 'neither fields nor tags'}`);
      return;
    }
    edits.push({ noteId: id, fields: fields as Record<string, string> | undefined, tags: tags as string[] | undefined, why: isObject(e) && typeof e.why === 'string' ? e.why : '' });
  });
  return { edits, unreadable };
}

/** Every cloze number in a note's fields. */
export function clozeNumbers(fields: Record<string, string>): Set<number> {
  const out = new Set<number>();
  for (const v of Object.values(fields)) for (const m of v.matchAll(/\{\{c(\d+)::/g)) out.add(Number(m[1]));
  return out;
}

function check(p: Proposed, live: AnkiNoteFull | undefined, inDeck: boolean, shown: AnkiNoteFull | undefined, deck: string, seen: Set<number>): EditReview {
  const base = { noteId: p.noteId, why: p.why, cards: live?.cards ?? 0, studied: live?.studied ?? 0, clozeRemoved: [] as number[], clozeAdded: [] as number[] };
  if (!live) return { ...base, before: null, after: null, changed: [], problems: ['Anki has no note with this id.'] };
  const before: NoteContent = { fields: live.fields, tags: live.tags };
  const after: NoteContent = { fields: { ...live.fields }, tags: p.tags ? [...p.tags] : [...live.tags] };
  const problems: string[] = [];
  if (seen.has(p.noteId)) problems.push('Proposed twice: only the first edit of a note is used.');
  seen.add(p.noteId);
  if (!inDeck) problems.push(`This note is not in ${deck}.`);
  if (!shown) problems.push(NOT_SHOWN);
  else if (!sameContent(shown, before)) problems.push(CHANGED_SINCE);
  for (const [name, value] of Object.entries(p.fields ?? {})) {
    if (!(name in live.fields)) problems.push(`${name} is not a field of ${live.modelName}; its fields are ${Object.keys(live.fields).join(', ')}.`);
    else after.fields[name] = value;
  }
  const changed = [...Object.keys(live.fields).filter((n) => !same(before.fields[n]!, after.fields[n]!)), ...(sameContent(before, after, ['tags']) ? [] : ['tags'])];
  if (changed.length === 0 && problems.length === 0) problems.push('Nothing in it differs from what Anki has.');
  const first = Object.keys(live.fields)[0];
  if (first !== undefined && after.fields[first]!.trim() === '') problems.push(`It would leave ${first}, the first field, empty.`);
  const was = clozeNumbers(before.fields);
  const will = clozeNumbers(after.fields);
  return { ...base, before, after, changed, problems, clozeRemoved: [...was].filter((n) => !will.has(n)).sort((a, b) => a - b), clozeAdded: [...will].filter((n) => !was.has(n)).sort((a, b) => a - b) };
}

async function review(dir: string, deck: string, url: string): Promise<{ deck: string; proposed: boolean; edits: EditReview[]; unreadable: string[] }> {
  const proposal = readProposal(dir);
  if (proposal === null) return { deck, proposed: false, edits: [], unreadable: [] };
  const found = await named(url, deck);
  const name = found ?? deck;
  const ids = [...new Set(proposal.edits.map((e) => e.noteId))];
  const inDeck = new Set(found !== undefined && ids.length ? await invoke<number[]>(url, 'findNotes', { query: deckQuery(found) }) : []);
  const studied = new Set(found !== undefined && ids.length ? await invoke<number[]>(url, 'findCards', { query: `${deckQuery(found)} -is:new` }) : []);
  const info = ids.length ? await notesInfo(url, ids) : new Map<number, RawInfo>();
  const shown = readSnapshot(dir);
  const seen = new Set<number>();
  const edits = proposal.edits.map((p) => {
    const raw = info.get(p.noteId);
    return check(p, raw ? full(p.noteId, raw, studied) : undefined, inDeck.has(p.noteId), shown.get(p.noteId), name, seen);
  });
  return { deck: name, proposed: true, edits, unreadable: proposal.unreadable };
}

/** The agent's proposal, checked against Anki as it is now. Reads only. */
export function reviewEdits(dir: string, deck: string, url = ANKI_CONNECT_URL): Promise<EditsReview> {
  const undoable = readUndo(dir).length;
  return reading({ deck, proposed: existsSync(join(dir, EDITS)), edits: [] as EditReview[], unreadable: [] as string[], undoable }, async () => ({ ...(await review(dir, deck, url)), undoable }));
}

// ---- writing -------------------------------------------------------------------------

function readUndo(dir: string): UndoBatch[] {
  const data = readJsonFile(join(dir, UNDO)) as { batches?: UndoBatch[] } | undefined;
  return Array.isArray(data?.batches) ? data!.batches : [];
}

function writeUndo(dir: string, batches: UndoBatch[]): void {
  const path = join(dir, UNDO);
  if (batches.length === 0) rmSync(path, { force: true });
  else writeFileSync(path, JSON.stringify({ about: 'What AnkiEngine changed in Anki, and what was there before, newest last. Put back undoes the last batch.', batches }, null, 2) + '\n');
}

/** The fields and tags of `content` an updateNote is sent: only what changes. */
function payload(noteId: number, content: NoteContent, changed: string[]) {
  const fields = Object.fromEntries(changed.filter((n) => n !== 'tags').map((n) => [n, content.fields[n]!]));
  return { id: noteId, ...(Object.keys(fields).length ? { fields } : {}), ...(changed.includes('tags') ? { tags: content.tags } : {}) };
}

/**
 * deck.json's notes changed as Anki's were: each note whose model and first
 * field are `from`'s takes `to`'s changed fields and tags. One whose first
 * field is already `to`'s -- a verdict the writer applied to deck.json, then
 * proposed for Anki -- is found too, and made to match. Returns the ids
 * found there. deck.json is the agent's file and may take any of its three
 * shapes; only the notes array is touched.
 */
function syncDeckJson(dir: string, changes: { noteId: number; modelName: string; from: NoteContent; to: NoteContent; changed: string[] }[]): Set<number> {
  const found = new Set<number>();
  const path = join(dir, 'deck.json');
  if (!changes.length || !existsSync(path) || !statSync(path).isFile()) return found;
  const data = readJsonFile(path);
  const holder = isObject(data) && isObject(data.params) ? data.params : data;
  const notes = Array.isArray(holder) ? holder : isObject(holder) && Array.isArray(holder.notes) ? holder.notes : null;
  if (notes === null) return found;
  for (const c of changes) {
    const first = Object.keys(c.from.fields)[0];
    if (first === undefined) continue;
    for (const n of notes) {
      if (!isObject(n) || !isObject(n.fields) || n.modelName !== c.modelName || typeof n.fields[first] !== 'string') continue;
      const text = n.fields[first] as string;
      if (!same(text, c.from.fields[first]!) && !same(text, c.to.fields[first]!)) continue;
      for (const name of c.changed) {
        if (name === 'tags') n.tags = [...c.to.tags];
        else if (name in n.fields) n.fields[name] = c.to.fields[name];
      }
      found.add(c.noteId);
    }
  }
  if (found.size) writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
  return found;
}

async function ensureOpen(url: string): Promise<void> {
  const status = await ankiStatus(url);
  if (!status.reachable) throw new Error(status.error ?? NOT_OPEN);
}

/**
 * The ticked edits, written. Each is checked again first, against Anki as
 * it is at this moment; one that cannot go is left in anki-edits.json and
 * said why. The old versions are kept before the first write; each write is
 * read back; deck.json follows; the snapshot is read again.
 */
export async function applyEdits(dir: string, deck: string, noteIds: number[], url = ANKI_CONNECT_URL): Promise<ApplyResult> {
  await ensureOpen(url);
  const { deck: name, edits } = await review(dir, deck, url);
  const ticked = new Set(noteIds);
  const failed: ApplyResult['failed'] = [];
  const chosen: EditReview[] = [];
  const firstOf = new Set<number>();
  const open = await inBrowse(url);
  for (const e of edits) {
    if (!ticked.has(e.noteId) || firstOf.has(e.noteId)) continue;
    firstOf.add(e.noteId);
    if (e.problems.length || !e.before || !e.after) failed.push({ noteId: e.noteId, reason: e.problems[0] ?? 'It cannot be read.' });
    else if (open.has(e.noteId)) failed.push({ noteId: e.noteId, reason: IN_BROWSE });
    else chosen.push(e);
  }
  for (const id of ticked) if (!firstOf.has(id)) failed.push({ noteId: id, reason: `It is not among the edits in ${EDITS}.` });
  if (!chosen.length) return { applied: [], failed, undoable: readUndo(dir).length, emptied: 0 };

  // The old versions first: an edit Anki cannot undo is never written without them.
  const batches = readUndo(dir);
  const batch: UndoBatch = { at: new Date().toISOString(), deck: name, edits: chosen.map((e) => ({ noteId: e.noteId, before: e.before!, after: e.after!, changed: e.changed })) };
  writeUndo(dir, [...batches, batch]);

  const sent: EditReview[] = [];
  for (const e of chosen) {
    try {
      await invoke(url, 'updateNote', { note: payload(e.noteId, e.after!, e.changed) });
      sent.push(e);
    } catch (err) {
      failed.push({ noteId: e.noteId, reason: (err as Error).message });
    }
  }
  // Read back, and from here on the note as Anki holds it: its tags sorted and spelled its way, its text composed.
  const now = await notesInfo(url, sent.map((e) => e.noteId));
  const applied: { e: EditReview; live: NoteContent }[] = [];
  const kept: UndoEntry[] = [];
  for (const e of sent) {
    const raw = now.get(e.noteId);
    const live = raw ? held(raw) : null;
    if (live && sameContent(live, e.after!, e.changed)) applied.push({ e, live });
    else failed.push({ noteId: e.noteId, reason: NOT_TAKEN });
    // Anything that did change can be put back, even a half-taken edit: Put back looks for it as Anki has it.
    if (live && !sameContent(live, e.before!, e.changed)) kept.push({ noteId: e.noteId, before: e.before!, after: live, changed: e.changed });
  }
  writeUndo(dir, kept.length ? [...batches, { ...batch, edits: kept }] : batches);

  const inDeckJson = syncDeckJson(dir, applied.map(({ e, live }) => ({ noteId: e.noteId, modelName: now.get(e.noteId)?.modelName ?? '', from: e.before!, to: live, changed: e.changed })));
  dropFromProposal(dir, new Set(applied.map(({ e }) => e.noteId)));
  await snapshot(dir, name, url);
  return {
    applied: applied.map(({ e }) => ({ noteId: e.noteId, inDeckJson: inDeckJson.has(e.noteId) })),
    failed,
    undoable: readUndo(dir).length,
    emptied: applied.reduce((n, { e, live }) => n + emptiedBy(e.before!, live), 0),
  };
}

/** anki-edits.json without the edits applied; gone when none are left. */
function dropFromProposal(dir: string, done: Set<number>): void {
  if (!done.size) return;
  const path = join(dir, EDITS);
  const data = readJsonFile(path);
  const list = Array.isArray(data) ? data : isObject(data) && Array.isArray(data.edits) ? data.edits : null;
  if (list === null) return;
  const left = list.filter((e) => !(isObject(e) && done.has((e.noteId ?? e.id) as number)));
  if (left.length === 0) rmSync(path, { force: true });
  else writeFileSync(path, JSON.stringify(Array.isArray(data) ? left : { ...(data as object), edits: left }, null, 2) + '\n');
}

/** The proposal set aside: the person wants none of it. */
export function dismissEdits(dir: string): { removed: boolean } {
  const path = join(dir, EDITS);
  const removed = existsSync(path);
  rmSync(path, { force: true });
  return { removed };
}

/**
 * The last applied batch undone: each note that still holds what the edit
 * wrote gets back what was there; one changed in Anki since is left as it
 * is, and said so. deck.json follows. The batch is done with either way.
 */
export async function putBack(dir: string, url = ANKI_CONNECT_URL): Promise<PutBackResult> {
  await ensureOpen(url);
  const batches = readUndo(dir);
  const batch = batches.at(-1);
  if (!batch) return { restored: 0, skipped: [], undoable: 0, emptied: 0 };
  const live = await notesInfo(url, batch.edits.map((e) => e.noteId));
  const open = await inBrowse(url);
  const skipped: PutBackResult['skipped'] = [];
  // Notes still holding the edit because the write did not land, or was not tried: Put back can try them again.
  const retry = new Set<number>();
  const sent: (UndoEntry & { modelName: string })[] = [];
  for (const e of batch.edits) {
    const raw = live.get(e.noteId);
    if (!raw) {
      skipped.push({ noteId: e.noteId, reason: 'Anki no longer has this note.' });
      continue;
    }
    if (!sameContent(held(raw), e.after, e.changed)) {
      skipped.push({ noteId: e.noteId, reason: 'Changed in Anki since it was edited; left as it is.' });
      continue;
    }
    if (open.has(e.noteId)) {
      skipped.push({ noteId: e.noteId, reason: IN_BROWSE });
      retry.add(e.noteId);
      continue;
    }
    try {
      await invoke(url, 'updateNote', { note: payload(e.noteId, e.before, e.changed) });
      sent.push({ ...e, modelName: raw.modelName ?? '' });
    } catch (err) {
      skipped.push({ noteId: e.noteId, reason: (err as Error).message });
      retry.add(e.noteId);
    }
  }
  const now = await notesInfo(url, sent.map((e) => e.noteId));
  const restored: { e: (typeof sent)[number]; live: NoteContent }[] = [];
  for (const e of sent) {
    const raw = now.get(e.noteId);
    const live = raw ? held(raw) : null;
    if (live && sameContent(live, e.before, e.changed)) restored.push({ e, live });
    else {
      skipped.push({ noteId: e.noteId, reason: NOT_TAKEN });
      retry.add(e.noteId);
    }
  }
  // A write that did not land stays undoable; the rest of the batch is done with.
  const left = batch.edits.filter((e) => retry.has(e.noteId));
  writeUndo(dir, left.length ? [...batches.slice(0, -1), { ...batch, edits: left }] : batches.slice(0, -1));
  syncDeckJson(dir, restored.map(({ e, live }) => ({ noteId: e.noteId, modelName: e.modelName, from: e.after, to: live, changed: e.changed })));
  await snapshot(dir, batch.deck, url);
  return { restored: restored.length, skipped, undoable: readUndo(dir).length, emptied: restored.reduce((n, { e, live }) => n + emptiedBy(e.after, live), 0) };
}

// ---- methods -------------------------------------------------------------------------

export function ankiEditMethods(): Record<string, MethodHandler> {
  const str = (params: unknown, key: string): string => {
    const v = ((params ?? {}) as Record<string, unknown>)[key];
    if (typeof v !== 'string' || v === '') throw new InvalidParams(`${key} is required, a non-empty string`);
    return v;
  };
  const dir = (params: unknown): string => {
    const d = str(params, 'dir');
    if (!existsSync(d) || !statSync(d).isDirectory()) throw new InvalidParams(`dir is not a folder: ${d}`);
    return d;
  };
  return {
    'anki/deckCards': (params) => deckCards(str(params, 'deck')),
    'anki/snapshot': (params) => snapshot(dir(params), str(params, 'deck')),
    'anki/edits': (params) => reviewEdits(dir(params), str(params, 'deck')),
    'anki/applyEdits': (params) => {
      const ids = ((params ?? {}) as Record<string, unknown>).noteIds;
      if (!Array.isArray(ids) || !ids.every((n) => Number.isInteger(n))) throw new InvalidParams('noteIds must be a list of note ids');
      return applyEdits(dir(params), str(params, 'deck'), ids as number[]);
    },
    'anki/dismissEdits': (params) => dismissEdits(dir(params)),
    'anki/putBack': (params) => putBack(dir(params)),
  };
}
