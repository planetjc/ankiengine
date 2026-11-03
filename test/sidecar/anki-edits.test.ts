// Changing cards already in Anki (src/sidecar/anki-edits.ts), against the
// fake in fake-anki.ts, which does what AnkiConnect's updateNote does in
// Anki 26.5: a field name the note lacks is skipped without an error, tags
// come back sorted and spelled the collection's way, and guiSelectedNotes
// says what the Browse window has open.
//
// What is checked: the reads only read; an edit is refused, in words, when
// it names a field the note lacks, a note outside the deck or one the agent
// was not shown, or one changed in Anki since; a written edit keeps the
// cards and their reviews, is read back, is undoable, and changes deck.json
// with it, so the next Send to Anki adds nothing; a note open in Browse is
// not written; Put back undoes it and leaves alone a note the person
// changed since.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { after } from 'node:test';

import { READ_ONLY, UPDATES, startFakeAnki, type FakeAnki } from './fake-anki.ts';
import { TIMEOUT, makeTmpDir, spawnSidecar, sweepSidecars } from './helpers.ts';

after(sweepSidecars);

const DECK = 'Course::Lecture 3';
const NOT_OPEN = /Anki is not open, or the AnkiConnect add-on/;

interface Content {
  fields: Record<string, string>;
  tags: string[];
}
interface Review {
  noteId: number;
  why: string;
  before: Content | null;
  after: Content | null;
  changed: string[];
  cards: number;
  studied: number;
  problems: string[];
  clozeRemoved: number[];
  clozeAdded: number[];
}

/** A deck in Anki as sent from a deck.json beside it: two cloze notes, one studied. */
async function setup() {
  const fake = await startFakeAnki();
  const dir = makeTmpDir('ape-anki-edits-');
  const a = '{{c1::Hexokinase}} phosphorylates {{c2::glucose}}';
  const b = '{{c1::Pyruvate}} enters the mitochondrion';
  const hexo = fake.addNote(DECK, a, ['review', 'learning'], 'Custom Cloze', { fields: { Extra: 'Slide 4' }, tags: ['bio'] });
  const pyr = fake.addNote(`${DECK}::Ch 1`, b, ['new']);
  const other = fake.addNote('Course::Lecture 30', 'not this deck');
  const note = (deckName: string, text: string, extra: string, tags: string[]) => ({ deckName, modelName: 'Custom Cloze', fields: { Text: text, Extra: extra, Source: '' }, tags });
  writeFileSync(join(dir, 'deck.json'), JSON.stringify({ deckName: DECK, notes: [note(DECK, a, 'Slide 4', ['bio']), note(`${DECK}::Ch 1`, b, '', [])] }, null, 2));
  const s = spawnSidecar({ env: { APE_ANKI_CONNECT: fake.url } });
  await s.ready;
  let id = 1;
  const call = async <T,>(method: string, params: Record<string, unknown>) => {
    const r = await s.request(id++, method, params);
    if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
    return r.result as T;
  };
  const propose = (edits: unknown) => writeFileSync(join(dir, 'anki-edits.json'), JSON.stringify(edits));
  const text = (nid: number) => (fake.notes.find((n) => n.id === nid)!.fields as Record<string, string>).Text;
  return { fake, dir, s, call, propose, text, hexo, pyr, other, a, b };
}

const writes = (fake: FakeAnki) => fake.calls.map((c) => c.action).filter((a) => !READ_ONLY.has(a));

test('anki/deckCards: every note in the deck and its subdecks in full, oldest first, with studied counts; only reads; Anki closed is an answer', { timeout: TIMEOUT }, async () => {
  const t = await setup();
  const r = await t.call<{ reachable: boolean; deck: string; exists: boolean; notes: { noteId: number; modelName: string; fields: Record<string, string>; tags: string[]; cards: number; studied: number; mod: number }[] }>('anki/deckCards', { deck: 'course::lecture 3' });
  assert.equal(r.reachable, true);
  assert.equal(r.deck, DECK, 'as Anki spells it');
  assert.deepEqual(r.notes.map((n) => n.noteId), [t.hexo, t.pyr], 'Lecture 30 is not Lecture 3');
  const [h] = r.notes;
  assert.deepEqual(Object.keys(h!.fields), ['Text', 'Extra', 'Source'], "in the note type's order");
  assert.deepEqual([h!.fields.Extra, h!.tags, h!.cards, h!.studied, h!.modelName], ['Slide 4', ['bio'], 2, 2, 'Custom Cloze']);
  assert.deepEqual([r.notes[1]!.cards, r.notes[1]!.studied], [1, 0]);
  assert.ok(h!.mod > 0);
  assert.deepEqual(writes(t.fake), []);
  await t.fake.close();
  const closed = await t.call<{ reachable: boolean; error: string; notes: unknown[] }>('anki/deckCards', { deck: DECK });
  assert.equal(closed.reachable, false);
  assert.match(closed.error, NOT_OPEN);
  assert.deepEqual(closed.notes, []);
  assert.equal(await t.s.end(), 0);
});

test('anki/snapshot: the deck written beside the material for the agent; no such deck, or Anki closed, and the old file goes', { timeout: TIMEOUT }, async () => {
  const t = await setup();
  const path = join(t.dir, '.anki-cards.json');
  const r = await t.call<{ total: number; path: string }>('anki/snapshot', { dir: t.dir, deck: DECK });
  assert.equal(r.total, 2);
  assert.equal(r.path, path);
  const body = JSON.parse(readFileSync(path, 'utf8')) as { deck: string; notes: { noteId: number; fields: Record<string, string> }[] };
  assert.equal(body.deck, DECK);
  assert.deepEqual(body.notes.map((n) => n.fields.Text), [t.a, t.b]);
  assert.deepEqual(writes(t.fake), [], 'a snapshot reads Anki and writes only the file');

  const none = await t.call<{ exists: boolean; path: null }>('anki/snapshot', { dir: t.dir, deck: 'No such deck' });
  assert.deepEqual([none.exists, none.path], [false, null]);
  assert.ok(!existsSync(path), 'a deck Anki lacks leaves nothing to read');
  assert.ok(!t.fake.decks.includes('No such deck'), 'and is not made');

  await t.call('anki/snapshot', { dir: t.dir, deck: DECK });
  await t.fake.close();
  const closed = await t.call<{ reachable: boolean; path: null }>('anki/snapshot', { dir: t.dir, deck: DECK });
  assert.deepEqual([closed.reachable, closed.path], [false, null]);
  assert.ok(!existsSync(path), 'Anki closed: what was read before is not offered as current');
  assert.equal(await t.s.end(), 0);
});

test('anki/edits: each edit with its before and after; refused in words when a field is not the note\'s, the note is outside the deck, unseen, or changed since; cloze numbers counted; only reads', { timeout: TIMEOUT }, async () => {
  const t = await setup();
  await t.call('anki/snapshot', { dir: t.dir, deck: DECK });
  const late = t.fake.addNote(DECK, '{{c1::Added}} after the snapshot');
  t.propose({
    edits: [
      { noteId: t.hexo, fields: { Text: '{{c1::Hexokinase}} phosphorylates {{c3::glucose}} first' }, why: 'the slide says first' },
      { noteId: t.pyr, fields: { Txt: 'typo in the field name' } },
      { noteId: t.other, fields: { Text: 'out of the deck' } },
      { noteId: late, fields: { Text: '{{c1::x}}' } },
      { noteId: 999999, tags: ['x'] },
      { noteId: t.pyr, fields: { Text: t.b } },
      { noteId: t.hexo, tags: ['bio', 'second'] },
      { fields: { Text: 'no id' } },
      { noteId: t.pyr, tags: ['two words'] },
    ],
  });
  const r = await t.call<{ reachable: boolean; proposed: boolean; edits: Review[]; unreadable: string[]; undoable: number }>('anki/edits', { dir: t.dir, deck: DECK });
  assert.equal(r.proposed, true);
  assert.equal(r.edits.length, 7);
  assert.deepEqual(r.unreadable, ['entry 8: no noteId', 'entry 9: tags must be a list of words without spaces']);
  const [hexo, typo, other, unseen, missing, nothing, twice] = r.edits;

  assert.deepEqual(hexo!.problems, []);
  assert.equal(hexo!.before!.fields.Text, t.a);
  assert.equal(hexo!.after!.fields.Extra, 'Slide 4', 'a field not named is kept');
  assert.deepEqual(hexo!.changed, ['Text']);
  assert.deepEqual([hexo!.clozeRemoved, hexo!.clozeAdded], [[2], [3]]);
  assert.deepEqual([hexo!.cards, hexo!.studied, hexo!.why], [2, 2, 'the slide says first']);

  assert.match(typo!.problems.join(' '), /Txt is not a field of Custom Cloze; its fields are Text, Extra, Source/);
  assert.match(other!.problems.join(' '), /not in Course::Lecture 3/);
  assert.match(unseen!.problems.join(' '), /not shown this note/);
  assert.match(missing!.problems.join(' '), /no note with this id/);
  assert.match(nothing!.problems.join(' '), /Proposed twice/);
  assert.match(twice!.problems.join(' '), /Proposed twice/);

  t.fake.edit(t.pyr, { fields: { Extra: 'the person added this' } });
  t.propose([{ noteId: t.pyr, fields: { Text: '{{c1::Pyruvate}} is carried into the mitochondrion' } }]);
  const since = await t.call<{ edits: Review[] }>('anki/edits', { dir: t.dir, deck: DECK });
  assert.match(since.edits[0]!.problems.join(' '), /Changed in Anki since the agent read it/);

  await t.call('anki/snapshot', { dir: t.dir, deck: DECK });
  t.propose([{ noteId: t.hexo, fields: { Text: '  ' } }, { noteId: t.pyr, fields: { Text: t.b }, tags: [] }]);
  const empty = await t.call<{ edits: Review[] }>('anki/edits', { dir: t.dir, deck: DECK });
  assert.match(empty.edits[0]!.problems.join(' '), /Text, the first field, empty/);
  assert.deepEqual(empty.edits[1]!.problems, ['Nothing in it differs from what Anki has.']);

  assert.deepEqual(writes(t.fake), []);
  await t.fake.close();
  const closed = await t.call<{ reachable: boolean; error: string }>('anki/edits', { dir: t.dir, deck: DECK });
  assert.equal(closed.reachable, false);
  assert.match(closed.error, NOT_OPEN);
  assert.equal(await t.s.end(), 0);
});

test('anki/applyEdits: the ticked edit written and read back, the cards and their reviews kept, deck.json changed with it so a send adds nothing, the rest left proposed', { timeout: TIMEOUT }, async () => {
  const t = await setup();
  await t.call('anki/snapshot', { dir: t.dir, deck: DECK });
  const reworded = '{{c1::Hexokinase}} phosphorylates {{c2::glucose}} to G6P';
  t.propose({ edits: [{ noteId: t.hexo, fields: { Text: reworded }, tags: ['bio', 'glycolysis'] }, { noteId: t.pyr, fields: { Extra: 'not ticked' } }] });
  const cardsBefore = t.fake.cards.filter((c) => c.nid === t.hexo).map((c) => ({ ...c }));

  const r = await t.call<{ applied: { noteId: number; inDeckJson: boolean }[]; failed: unknown[]; undoable: number }>('anki/applyEdits', { dir: t.dir, deck: DECK, noteIds: [t.hexo] });
  assert.deepEqual(r, { applied: [{ noteId: t.hexo, inDeckJson: true }], failed: [], undoable: 1, emptied: 0 });
  assert.equal(t.text(t.hexo), reworded);
  assert.deepEqual(t.fake.notes.find((n) => n.id === t.hexo)!.tags, ['bio', 'glycolysis']);
  assert.deepEqual(t.fake.cards.filter((c) => c.nid === t.hexo), cardsBefore, 'the same cards, studied as they were');
  assert.deepEqual([...new Set(writes(t.fake))], [...UPDATES], 'updateNote is the only write');
  const sent = t.fake.calls.find((c) => c.action === 'updateNote')!.params.note as Record<string, unknown>;
  assert.deepEqual(Object.keys(sent.fields as object), ['Text'], 'only what changes is sent');

  const deck = JSON.parse(readFileSync(join(t.dir, 'deck.json'), 'utf8')) as { deckName: string; notes: Content[] };
  assert.equal(deck.deckName, DECK, 'the rest of deck.json kept');
  assert.equal(deck.notes[0]!.fields.Text, reworded);
  assert.deepEqual(deck.notes[0]!.tags, ['bio', 'glycolysis']);
  assert.equal(deck.notes[0]!.fields.Extra, 'Slide 4');
  assert.equal(deck.notes[1]!.fields.Text, t.b);
  const existing = await t.call<{ existing: number; total: number }>('anki/existing', { path: join(t.dir, 'deck.json') });
  assert.deepEqual([existing.existing, existing.total], [2, 2], 'Send to Anki would add nothing');

  const left = JSON.parse(readFileSync(join(t.dir, 'anki-edits.json'), 'utf8')) as { edits: { noteId: number }[] };
  assert.deepEqual(left.edits.map((e) => e.noteId), [t.pyr], 'the unticked edit is still proposed');
  const snap = JSON.parse(readFileSync(join(t.dir, '.anki-cards.json'), 'utf8')) as { notes: Content[] };
  assert.equal(snap.notes[0]!.fields.Text, reworded, 'the agent is shown what Anki holds now');

  await t.call('anki/applyEdits', { dir: t.dir, deck: DECK, noteIds: [t.pyr] });
  assert.ok(!existsSync(join(t.dir, 'anki-edits.json')), 'nothing left to propose');
  await t.fake.close();
  assert.equal(await t.s.end(), 0);
});

test('anki/applyEdits: a card the writer already changed in deck.json, as a verdict said, is found there by its new text', { timeout: TIMEOUT }, async () => {
  const t = await setup();
  await t.call('anki/snapshot', { dir: t.dir, deck: DECK });
  const fixed = '{{c1::Pyruvate}} is carried into the mitochondrion';
  const path = join(t.dir, 'deck.json');
  writeFileSync(path, readFileSync(path, 'utf8').replace(t.b, fixed));
  t.propose([{ noteId: t.pyr, fields: { Text: fixed } }]);
  const r = await t.call<{ applied: { noteId: number; inDeckJson: boolean }[] }>('anki/applyEdits', { dir: t.dir, deck: DECK, noteIds: [t.pyr] });
  assert.deepEqual(r.applied, [{ noteId: t.pyr, inDeckJson: true }]);
  const existing = await t.call<{ existing: number; total: number }>('anki/existing', { path });
  assert.deepEqual([existing.existing, existing.total], [2, 2], 'deck.json and Anki agree');
  await t.fake.close();
  assert.equal(await t.s.end(), 0);
});

test('anki/applyEdits: a cloze number added is a new card and the studied ones stay; one taken out leaves its card, counted as emptied, and so does Put back', { timeout: TIMEOUT }, async () => {
  const t = await setup();
  await t.call('anki/snapshot', { dir: t.dir, deck: DECK });
  t.propose([{ noteId: t.hexo, fields: { Text: '{{c1::Hexokinase}} phosphorylates {{c3::glucose}}' } }]);
  const r = await t.call<{ applied: unknown[]; emptied: number }>('anki/applyEdits', { dir: t.dir, deck: DECK, noteIds: [t.hexo] });
  assert.equal(r.applied.length, 1);
  assert.equal(r.emptied, 1, "c2's card is left empty");
  const cards = t.fake.cards.filter((c) => c.nid === t.hexo).map((c) => [c.ord, c.state]);
  assert.deepEqual(cards, [[0, 'review'], [1, 'learning'], [2, 'new']]);
  const back = await t.call<{ restored: number; emptied: number }>('anki/putBack', { dir: t.dir });
  assert.deepEqual([back.restored, back.emptied], [1, 1], "c2 has its text again; c3's new card is left empty");
  assert.equal(t.text(t.hexo), t.a);
  await t.fake.close();
  assert.equal(await t.s.end(), 0);
});

test('anki/applyEdits: a note changed in Anki after the review, or one Anki did not keep, is not counted as done; nothing is undone that was not changed', { timeout: TIMEOUT }, async () => {
  const t = await setup();
  await t.call('anki/snapshot', { dir: t.dir, deck: DECK });
  t.propose([{ noteId: t.hexo, fields: { Extra: 'Slide 4, top' } }, { noteId: t.pyr, fields: { Extra: 'Slide 9' } }]);
  // Reviewed, then the person edits one card in Anki before pressing Apply; Anki answers the other's write and keeps nothing.
  await t.call('anki/edits', { dir: t.dir, deck: DECK });
  t.fake.edit(t.hexo, { fields: { Extra: 'the person wrote this' } });
  t.fake.stuck.add(t.pyr);
  const r = await t.call<{ applied: unknown[]; failed: { noteId: number; reason: string }[]; undoable: number }>('anki/applyEdits', { dir: t.dir, deck: DECK, noteIds: [t.hexo, t.pyr] });
  assert.deepEqual(r.applied, []);
  assert.equal(r.failed.length, 2);
  assert.match(r.failed.find((f) => f.noteId === t.hexo)!.reason, /Changed in Anki since/);
  assert.match(r.failed.find((f) => f.noteId === t.pyr)!.reason, /Anki did not keep the change/);
  assert.equal((t.fake.notes.find((n) => n.id === t.hexo)!.fields as Record<string, string>).Extra, 'the person wrote this', "the person's edit stands");
  assert.equal(r.undoable, 0, 'nothing changed, so nothing to put back');
  assert.ok(!existsSync(join(t.dir, '.ape-anki-undo.json')));
  assert.ok(existsSync(join(t.dir, 'anki-edits.json')), 'both still proposed');
  const deck = readFileSync(join(t.dir, 'deck.json'), 'utf8');
  assert.ok(!deck.includes('Slide 9'), 'deck.json follows only what Anki took');
  await t.fake.close();
  assert.equal(await t.s.end(), 0);
});

test('anki/applyEdits: tags come back as Anki holds them -- sorted, spelled as the collection has them -- and count as taken; deck.json and Put back use that', { timeout: TIMEOUT }, async () => {
  const t = await setup();
  // Another deck already spells it "Glycolysis": Anki keeps that spelling for every note.
  t.fake.addNote('Course::Lecture 30', '{{c1::x}} elsewhere', ['new'], 'Custom Cloze', { tags: ['Glycolysis'] });
  await t.call('anki/snapshot', { dir: t.dir, deck: DECK });
  t.propose([{ noteId: t.hexo, tags: ['zeta', 'glycolysis', 'bio'] }]);
  const r = await t.call<{ applied: { noteId: number; inDeckJson: boolean }[]; failed: unknown[] }>('anki/applyEdits', { dir: t.dir, deck: DECK, noteIds: [t.hexo] });
  assert.deepEqual(r.failed, [], 'read back in another order and case, the tags are what was asked');
  assert.deepEqual(r.applied, [{ noteId: t.hexo, inDeckJson: true }]);
  assert.deepEqual(t.fake.notes.find((n) => n.id === t.hexo)!.tags, ['bio', 'Glycolysis', 'zeta']);
  const deck = JSON.parse(readFileSync(join(t.dir, 'deck.json'), 'utf8')) as { notes: Content[] };
  assert.deepEqual(deck.notes[0]!.tags, ['bio', 'Glycolysis', 'zeta'], 'deck.json holds what Anki holds');
  const undo = JSON.parse(readFileSync(join(t.dir, '.ape-anki-undo.json'), 'utf8')) as { batches: { edits: { after: Content }[] }[] };
  assert.deepEqual(undo.batches[0]!.edits[0]!.after.tags, ['bio', 'Glycolysis', 'zeta']);

  await t.call('anki/snapshot', { dir: t.dir, deck: DECK });
  t.propose([{ noteId: t.hexo, tags: ['ZETA', 'bio', 'glycolysis'] }]);
  const same = await t.call<{ edits: Review[] }>('anki/edits', { dir: t.dir, deck: DECK });
  assert.deepEqual(same.edits[0]!.problems, ['Nothing in it differs from what Anki has.'], 'order and case alone are no change to Anki');
  await t.call('anki/dismissEdits', { dir: t.dir });

  const back = await t.call<{ restored: number; skipped: unknown[] }>('anki/putBack', { dir: t.dir });
  assert.deepEqual([back.restored, back.skipped], [1, []]);
  assert.deepEqual(t.fake.notes.find((n) => n.id === t.hexo)!.tags, ['bio']);
  assert.deepEqual((JSON.parse(readFileSync(join(t.dir, 'deck.json'), 'utf8')) as { notes: Content[] }).notes[0]!.tags, ['bio']);
  await t.fake.close();
  assert.equal(await t.s.end(), 0);
});

test("anki/applyEdits and anki/putBack: a note selected in Anki's Browse window is not written -- its editor would put the old text back -- and stays to try again", { timeout: TIMEOUT }, async () => {
  const t = await setup();
  await t.call('anki/snapshot', { dir: t.dir, deck: DECK });
  t.propose([{ noteId: t.hexo, fields: { Extra: 'Slide 4, top' } }, { noteId: t.pyr, fields: { Extra: 'Slide 9' } }]);
  t.fake.browsing.add(t.hexo);
  const r = await t.call<{ applied: { noteId: number }[]; failed: { noteId: number; reason: string }[] }>('anki/applyEdits', { dir: t.dir, deck: DECK, noteIds: [t.hexo, t.pyr] });
  assert.deepEqual(r.applied.map((a) => a.noteId), [t.pyr]);
  assert.deepEqual(r.failed.map((f) => f.noteId), [t.hexo]);
  assert.match(r.failed[0]!.reason, /selected in Anki's Browse window, which puts its old text back as soon as the selection moves/);
  const wrote = t.fake.calls.filter((c) => c.action === 'updateNote').map((c) => (c.params.note as { id: number }).id);
  assert.deepEqual(wrote, [t.pyr], 'nothing sent for the note open in Browse');
  const left = JSON.parse(readFileSync(join(t.dir, 'anki-edits.json'), 'utf8')) as { noteId: number }[];
  assert.deepEqual(left.map((e) => e.noteId), [t.hexo], 'still proposed');

  t.fake.browsing.clear();
  t.fake.browsing.add(t.pyr);
  const later = await t.call<{ applied: unknown[] }>('anki/applyEdits', { dir: t.dir, deck: DECK, noteIds: [t.hexo] });
  assert.equal(later.applied.length, 1, 'once Browse has moved on it goes');
  // The last batch is hexo's; pyr's is before it.
  t.fake.browsing.add(t.hexo);
  const blocked = await t.call<{ restored: number; skipped: { reason: string }[]; undoable: number }>('anki/putBack', { dir: t.dir });
  assert.equal(blocked.restored, 0);
  assert.match(blocked.skipped[0]!.reason, /Browse window/);
  assert.equal(blocked.undoable, 2, 'the batch waits to be put back');
  t.fake.browsing.clear();
  const done = await t.call<{ restored: number; undoable: number }>('anki/putBack', { dir: t.dir });
  assert.deepEqual([done.restored, done.undoable], [1, 1]);
  assert.equal((t.fake.notes.find((n) => n.id === t.hexo)!.fields as Record<string, string>).Extra, 'Slide 4');
  await t.fake.close();
  assert.equal(await t.s.end(), 0);
});

test('anki/putBack: the last batch undone in Anki and deck.json; a note the person changed since is left as it is', { timeout: TIMEOUT }, async () => {
  const t = await setup();
  await t.call('anki/snapshot', { dir: t.dir, deck: DECK });
  t.propose([{ noteId: t.hexo, fields: { Text: '{{c1::Hexokinase}} phosphorylates {{c2::glucose}} first' } }, { noteId: t.pyr, fields: { Extra: 'Slide 9' } }]);
  await t.call('anki/applyEdits', { dir: t.dir, deck: DECK, noteIds: [t.hexo, t.pyr] });
  t.fake.edit(t.pyr, { fields: { Extra: 'Slide 9, the person corrected it' } });

  const r = await t.call<{ restored: number; skipped: { noteId: number; reason: string }[]; undoable: number }>('anki/putBack', { dir: t.dir });
  assert.equal(r.restored, 1);
  assert.deepEqual(r.skipped.map((s) => s.noteId), [t.pyr]);
  assert.match(r.skipped[0]!.reason, /Changed in Anki since it was edited/);
  assert.equal(r.undoable, 0);
  assert.equal(t.text(t.hexo), t.a);
  assert.equal((t.fake.notes.find((n) => n.id === t.pyr)!.fields as Record<string, string>).Extra, 'Slide 9, the person corrected it');
  const deck = JSON.parse(readFileSync(join(t.dir, 'deck.json'), 'utf8')) as { notes: Content[] };
  assert.equal(deck.notes[0]!.fields.Text, t.a, 'deck.json put back with Anki');
  const nothing = await t.call<{ restored: number; undoable: number }>('anki/putBack', { dir: t.dir });
  assert.deepEqual([nothing.restored, nothing.undoable], [0, 0]);
  await t.fake.close();
  assert.equal(await t.s.end(), 0);
});

test('anki/applyEdits and anki/putBack: Anki closed is -32000 in words; bad params are -32602; anki/dismissEdits takes the proposal away', { timeout: TIMEOUT }, async () => {
  const t = await setup();
  t.propose([{ noteId: t.hexo, tags: ['x'] }]);
  await assert.rejects(t.call('anki/applyEdits', { dir: t.dir, deck: DECK, noteIds: 'all' }), (e: { code: number }) => e.code === -32602);
  await assert.rejects(t.call('anki/edits', { dir: join(t.dir, 'nope'), deck: DECK }), (e: { code: number }) => e.code === -32602);
  assert.deepEqual(await t.call('anki/dismissEdits', { dir: t.dir }), { removed: true });
  assert.ok(!existsSync(join(t.dir, 'anki-edits.json')));
  await t.fake.close();
  await assert.rejects(t.call('anki/applyEdits', { dir: t.dir, deck: DECK, noteIds: [t.hexo] }), (e: { code: number; message: string }) => e.code === -32000 && NOT_OPEN.test(e.message));
  await assert.rejects(t.call('anki/putBack', { dir: t.dir }), (e: { code: number }) => e.code === -32000);
  assert.equal(await t.s.end(), 0);
});
