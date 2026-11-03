// What the agent is told about the steps, and the lines it answers with.
// A writer told only its current step answered a note mid-extract with "I
// already extracted it" and set off on the rest its own way.
import assert from 'node:assert/strict';
import test from 'node:test';

import { directives, STAGES, stepsNote, withoutDirectives, type Step } from '../src/agent/steps-note.ts';

const steps = (running: string | null, doneThrough: number): Step[] =>
  STAGES.map((stage, i) => ({ stage, about: `about ${stage}`, state: stage === running ? 'running' : i < doneThrough ? 'done' : i === doneThrough && !running ? 'next' : 'not yet' }));

test('the note lists all eight steps with their state, says what is running, and how to answer', () => {
  const n = stepsNote(steps('extract', 0), 'ISF::Biochem');
  assert.match(n, /not typed by the person/);
  assert.match(n, /\(ISF::Biochem\)/);
  assert.match(n, /1\. extract — running\n/);
  assert.match(n, /2\. inventory review — not yet \(about inventory review\)/);
  assert.match(n, /Running now: extract\./);
  assert.match(n, /AnkiEngine: done <step>/);
  assert.match(n, /AnkiEngine: run <step>/);
  assert.doesNotMatch(n, /APE/, 'the note asks for the current name only');
  const idle = stepsNote(steps(null, 1), '');
  assert.match(idle, /1\. extract — done\n/, 'a done step is not explained again');
  assert.match(idle, /Nothing is running; next is inventory review\./);
});

test('directive lines are found at the end of a reply, in order, whatever markdown dresses them', () => {
  const reply = 'The inventory is already written.\n\nAnkiEngine: done extract\n**AnkiEngine: done inventory review**\n`AnkiEngine: run organize`.';
  assert.deepEqual(directives(reply), [
    { verb: 'done', stage: 'extract' },
    { verb: 'done', stage: 'inventory review' },
    { verb: 'run', stage: 'organize' },
  ]);
  assert.equal(withoutDirectives(reply), 'The inventory is already written.');
});

test('an agent still writing the old name is understood, and its lines are taken out of the reply too', () => {
  const reply = 'Done with the inventory.\n\nAPE: done extract\n**APE: done inventory review**\n`APE: run organize`.';
  assert.deepEqual(directives(reply), [
    { verb: 'done', stage: 'extract' },
    { verb: 'done', stage: 'inventory review' },
    { verb: 'run', stage: 'organize' },
  ]);
  assert.equal(withoutDirectives(reply), 'Done with the inventory.');
  const mixed = 'Moving on.\n\nAPE: done organize\nAnkiEngine: run plan review';
  assert.deepEqual(directives(mixed), [
    { verb: 'done', stage: 'organize' },
    { verb: 'run', stage: 'plan review' },
  ]);
  assert.equal(withoutDirectives(mixed), 'Moving on.');
});

test('a step the app does not have, or a mention mid-sentence, moves nothing', () => {
  assert.deepEqual(directives('AnkiEngine: done everything\nAnkiEngine: run the rest'), []);
  assert.deepEqual(directives('APE: done everything\nAPE: run the rest'), []);
  assert.deepEqual(directives('I could write "AnkiEngine: done extract" if you want.'), [], 'only a line of its own');
  assert.deepEqual(directives('I could write "APE: done extract" if you want.'), [], 'only a line of its own');
  assert.deepEqual(directives('ankiengine:  DONE   Inventory  Review'), [{ verb: 'done', stage: 'inventory review' }], 'spacing and case are forgiven');
  assert.deepEqual(directives('ape:  DONE   Inventory  Review'), [{ verb: 'done', stage: 'inventory review' }], 'spacing and case are forgiven');
});

test('the name elsewhere in a reply is not a command', () => {
  assert.deepEqual(directives('AnkiEngine is done extract'), [], 'no colon');
  assert.deepEqual(directives('APE done extract'), [], 'no colon');
  assert.deepEqual(directives('The APE method says: done extract'), [], 'the name is not at the start of the line');
  assert.deepEqual(directives('SHAPE: done extract\nDRAPE: run organize'), [], 'a longer word ending in APE');
  assert.deepEqual(directives('MyAnkiEngine: run organize'), [], 'a longer word ending in AnkiEngine');
  const prose = 'AnkiEngine: the extract step is done. APE was the old name.';
  assert.deepEqual(directives(prose), [], 'prose after the name is not a verb and a step');
  assert.equal(withoutDirectives(prose), prose, 'and nothing is taken out of it');
});

test('files added after the steps ran are named, and the steps said to add to their files', () => {
  const n = stepsNote(steps(null, 0), 'Bio::L1', ['study guide.pdf', 'notes.txt']);
  assert.match(n, /Files added to this deck after its steps ran: study guide\.pdf, notes\.txt\. The steps run again on those alone/);
  assert.doesNotMatch(stepsNote(steps(null, 0), 'Bio::L1'), /Files added/);
});

test('a deck in Anki: the note says where its cards are read and how one is changed; a deck not in Anki is not told', () => {
  const n = stepsNote(steps(null, 7), 'Bio::L1', [], { deck: 'Bio::L1', total: 12 });
  assert.match(n, /Bio::L1 holds 12 notes, subdecks included/);
  assert.match(n, /\.anki-cards\.json in the course folder, read from Anki just now/);
  assert.match(n, /write anki-edits\.json in the course folder/);
  assert.match(n, /"noteId": <from \.anki-cards\.json>/);
  assert.match(n, /Keep each cloze number as it is/);
  assert.match(n, /do not change deck\.json yourself/);
  assert.match(n, /except when applying verdicts/);
  assert.match(n, /AnkiEngine: edit anki/);
  assert.match(stepsNote(steps(null, 7), 'Bio::L1', [], { deck: 'Bio::L1', total: 1 }), /holds one note/);
  assert.doesNotMatch(stepsNote(steps(null, 7), 'Bio::L1'), /anki-edits|anki-cards/);
});

test('"AnkiEngine: edit anki" asks the app to show the proposed changes; edit with anything else moves nothing', () => {
  const reply = 'I rewrote card 4 to match the slide.\n\n**AnkiEngine: edit anki**';
  assert.deepEqual(directives(reply), [{ verb: 'edit', stage: 'anki' }]);
  assert.equal(withoutDirectives(reply), 'I rewrote card 4 to match the slide.');
  assert.deepEqual(directives('AnkiEngine: edit  Anki.'), [{ verb: 'edit', stage: 'anki' }]);
  assert.deepEqual(directives('AnkiEngine: edit deck.json\nAnkiEngine: edit extract'), []);
  assert.deepEqual(directives('AnkiEngine: done cards\nAnkiEngine: edit anki'), [{ verb: 'done', stage: 'cards' }, { verb: 'edit', stage: 'anki' }]);
});
