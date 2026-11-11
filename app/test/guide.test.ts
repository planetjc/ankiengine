// guide.ts: whether a launch opens the getting-started guide. Wrong one way,
// everyone who updates is greeted by a walkthrough they do not need; wrong
// the other, the person it was written for never sees it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guideAtLaunch } from '../src/agent/guide.ts';

test('guideAtLaunch: a first launch, nothing chosen and nothing made, opens it', () => {
  assert.equal(guideAtLaunch(null, false, true), 'open');
});

test('guideAtLaunch: a guide left part way opens again, even with the agent it chose', () => {
  assert.equal(guideAtLaunch('open', false, true), 'open');
  assert.equal(guideAtLaunch('open', true, true), 'open', 'the agent was chosen in the guide itself');
});

test('guideAtLaunch: someone who already has a deck or a class never sees it, and it is recorded', () => {
  assert.equal(guideAtLaunch(null, true, false), 'done');
  assert.equal(guideAtLaunch(null, false, false), 'done');
  assert.equal(guideAtLaunch('open', true, false), 'done', 'the guide made its deck, then the app was closed');
});

test('guideAtLaunch: an agent chosen before there was a guide means someone who knew the way', () => {
  assert.equal(guideAtLaunch(null, true, true), 'done');
});

test('guideAtLaunch: finished or skipped stays that way, even with every deck deleted', () => {
  assert.equal(guideAtLaunch('done', false, true), 'leave');
});

test('guideAtLaunch: a library that could not be read decides nothing', () => {
  assert.equal(guideAtLaunch(null, false, null), 'leave');
  assert.equal(guideAtLaunch('open', false, null), 'leave');
});
