// Changes to cards in Anki as the person sees them before saying yes
// (src/agent/anki-edits.ts): the words marked, the warnings, which start
// ticked, and the line said after each button.
import assert from 'node:assert/strict';
import test from 'node:test';

import type { EditReview, EditsReview } from '../../dist/sidecar/anki-edits.js';
import { appliedLine, cardTitle, editNotes, plainText, putBackLine, renderEdits, startsTicked, tagDiff, wordDiff } from '../src/agent/anki-edits.ts';

const edit = (over: Partial<EditReview> = {}): EditReview => ({
  noteId: 101,
  why: 'The slide says it is the first step.',
  before: { fields: { Text: '{{c1::<b>Hexokinase</b>}} phosphorylates {{c2::glucose}}', Extra: 'Slide 4' }, tags: ['bio'] },
  after: { fields: { Text: '{{c1::<b>Hexokinase</b>}} phosphorylates {{c2::glucose}} first', Extra: 'Slide 4' }, tags: ['bio'] },
  changed: ['Text'],
  cards: 2,
  studied: 2,
  problems: [],
  clozeRemoved: [],
  clozeAdded: [],
  ...over,
});
const review = (edits: EditReview[], over: Partial<EditsReview> = {}): EditsReview => ({ reachable: true, error: null, deck: 'Bio::L3', proposed: true, edits, unreadable: [], undoable: 0, ...over });

test('wordDiff: words out in <del>, words in in <ins>, the rest as it was, everything escaped', () => {
  assert.equal(wordDiff('a b c', 'a b c'), 'a b c');
  assert.equal(wordDiff('a b c', 'a b c d'), 'a b c<ins> d</ins>');
  assert.equal(wordDiff('the old word here', 'the new word here'), 'the <del>old</del><ins>new</ins> word here');
  assert.equal(wordDiff('<b>x</b> & y', '<b>x</b> & z'), '&lt;b&gt;x&lt;/b&gt; &amp; <del>y</del><ins>z</ins>');
  assert.equal(wordDiff('', 'new'), '<ins>new</ins>');
  assert.equal(wordDiff('gone', ''), '<del>gone</del>');
  const long = Array.from({ length: 600 }, (_, i) => `w${i}`).join(' ');
  assert.equal(wordDiff(long, `${long}!`), `<del>${long}</del><ins>${long}!</ins>`, 'too long to compare word by word: all out, all in');
});

test('tagDiff: what goes in and out as Anki sees it -- order and case are no change', () => {
  assert.equal(tagDiff(['glycolysis', 'regulation'], ['Regulation', 'GLYCOLYSIS', 'pathway']), 'glycolysis regulation <ins>pathway</ins>');
  assert.equal(tagDiff(['bio', 'old'], ['bio', 'new', 'NEW']), 'bio <del>old</del> <ins>new</ins>');
  assert.equal(tagDiff(['a&b'], []), '<del>a&amp;b</del>');
  assert.equal(tagDiff([], []), '');
});

test('the warnings: a cloze number taken out warns and starts unticked; one added, and studied cards, are said', () => {
  assert.deepEqual(editNotes(edit()), { warnings: [], notes: ['All 2 of its cards are studied; the reviews are kept.'] });
  assert.equal(startsTicked(edit()), true);
  const out = edit({ clozeRemoved: [2] });
  assert.match(editNotes(out).warnings[0]!, /Takes out c2\. Its card stays in Anki, empty and still due, until Tools › Empty Cards deletes it along with its reviews\./);
  assert.equal(startsTicked(out), false);
  assert.match(editNotes(edit({ clozeAdded: [3, 4], studied: 0 })).notes.join(' '), /Adds c3, c4: 2 new cards/);
  assert.deepEqual(editNotes(edit({ studied: 0 })).notes, []);
  assert.deepEqual(editNotes(edit({ studied: 1 })).notes, ['1 of its 2 cards are studied; the reviews are kept.']);
  assert.equal(startsTicked(edit({ problems: ['Changed in Anki since the agent read it.'] })), false);
});

test('the panel: each change titled by its card, marked, with why; a blocked one cannot be ticked; the buttons only where they do something', () => {
  const html = renderEdits(review([edit(), edit({ noteId: 102, problems: ['Txt is not a field of Custom Cloze.'] }), edit({ noteId: 103, changed: ['tags'], after: { fields: edit().before!.fields, tags: ['bio', 'glycolysis'] } })]));
  assert.match(html, /The agent proposes 3 changes to cards in Bio::L3/);
  assert.match(html, /<strong>Hexokinase phosphorylates glucose<\/strong>/, 'titled by the first field, as text');
  assert.match(html, /data-anki-note="101" checked/);
  assert.match(html, /data-anki-note="102" disabled/);
  assert.match(html, /<ins> first<\/ins>/);
  assert.match(html, /The slide says it is the first step\./);
  assert.match(html, /<p class="ae-problem">Txt is not a field of Custom Cloze\.<\/p>/);
  assert.match(html, /<span class="ae-name">Tags<\/span><div class="ae-diff">bio <ins>glycolysis<\/ins><\/div>/);
  assert.match(html, /data-anki-apply/);
  assert.match(html, /data-anki-dismiss/);
  assert.doesNotMatch(html, /data-anki-putback/, 'nothing applied yet, nothing to put back');

  const blockedOnly = renderEdits(review([edit({ problems: ['x'] })]));
  assert.doesNotMatch(blockedOnly, /data-anki-apply/, 'no Apply when nothing can go');
  const closed = renderEdits(review([edit()], { reachable: false, error: 'Anki is not open.', undoable: 1 }));
  assert.match(closed, /Anki is not open\. The changes wait in anki-edits\.json until it is\./);
  assert.doesNotMatch(closed, /data-anki-apply|data-anki-putback|ae-list/);
  const after = renderEdits(review([], { proposed: false, undoable: 1 }), 'One card changed in Anki and in deck.json.');
  assert.match(after, /One card changed in Anki and in deck\.json\./);
  assert.match(after, /No changes are waiting\. The last ones put into Anki can be put back\./);
  assert.match(after, /data-anki-putback/);
  assert.doesNotMatch(after, /data-anki-dismiss/);
  assert.match(renderEdits(review([], { unreadable: ['entry 1: no noteId'] })), /not readable as a change: entry 1: no noteId/);
});

test('what each button did, in a line', () => {
  assert.equal(appliedLine({ applied: [{ noteId: 1, inDeckJson: true }], failed: [], undoable: 1, emptied: 0 }), 'One card changed in Anki and in deck.json.');
  assert.equal(
    appliedLine({ applied: [{ noteId: 1, inDeckJson: true }, { noteId: 2, inDeckJson: false }], failed: [{ noteId: 3, reason: 'Changed in Anki since the agent read it.' }], undoable: 1, emptied: 0 }),
    "2 cards changed in Anki. 1 of them is not in this deck's deck.json, so only Anki changed. One was not: Changed in Anki since the agent read it.",
  );
  assert.equal(
    appliedLine({ applied: [{ noteId: 1, inDeckJson: true }], failed: [], undoable: 1, emptied: 1 }),
    'One card changed in Anki and in deck.json. One card is left empty in Anki and still due; Tools › Empty Cards deletes it.',
  );
  assert.equal(appliedLine({ applied: [], failed: [], undoable: 0, emptied: 0 }), 'Nothing was changed.');
  assert.equal(putBackLine({ restored: 2, skipped: [], undoable: 0, emptied: 0 }), '2 cards put back as they were.');
  assert.equal(putBackLine({ restored: 2, skipped: [], undoable: 0, emptied: 2 }), '2 cards put back as they were. 2 cards are left empty in Anki and still due; Tools › Empty Cards deletes them.');
  assert.equal(putBackLine({ restored: 0, skipped: [{ noteId: 1, reason: 'Changed in Anki since it was edited; left as it is.' }], undoable: 0, emptied: 0 }), 'One was not: Changed in Anki since it was edited; left as it is.');
  assert.equal(plainText('{{c1::<b>A</b>}}&nbsp;&amp; b<br>c'), '{{c1::A}} & b c');
  assert.equal(cardTitle('{{c1::<b>E. coli</b>::which bacterium?}} has {{c2::one chromosome}}'), 'E. coli has one chromosome');
});
