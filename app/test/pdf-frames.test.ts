// framesOnDemand (pdf-extract.ts): while a page is drawn, pdf.js's frames come
// from a message, not from the display, so a window out of sight does not stop
// extract. A stand-in for `window` shows which of the two was asked: the
// display's own functions record every call and never run a callback, as a
// hidden webview's do not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { framesOnDemand, type FrameScope } from '../src/engine/pdf-extract.ts';

function hiddenWindow() {
  const asked: FrameRequestCallback[] = [];
  const cancelled: number[] = [];
  const scope: FrameScope = {
    requestAnimationFrame(callback) {
      asked.push(callback);
      return asked.length;
    },
    cancelAnimationFrame(handle) {
      cancelled.push(handle);
    },
  };
  return { scope, asked, cancelled, request: scope.requestAnimationFrame, cancel: scope.cancelAnimationFrame };
}

const aTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

test('a frame asked for during a hold arrives without the display', async () => {
  const w = hiddenWindow();
  const giveBack = framesOnDemand(w.scope);
  const times: number[] = [];
  const handle = w.scope.requestAnimationFrame((t) => times.push(t));
  assert.ok(handle, 'pdf.js keeps the handle only if it is truthy');
  assert.deepEqual(times, [], 'not inside the call that asked: a frame is a later turn');
  await aTurn();
  assert.equal(times.length, 1);
  assert.equal(typeof times[0], 'number');
  assert.equal(w.asked.length, 0, 'the display was never asked');
  giveBack();
});

test('a chain of frames, each asked from the one before, runs to its end -- how pdf.js draws a page', async () => {
  const w = hiddenWindow();
  const giveBack = framesOnDemand(w.scope);
  let steps = 0;
  await new Promise<void>((done) => {
    const step = () => {
      steps += 1;
      if (steps < 25) w.scope.requestAnimationFrame(step);
      else done();
    };
    w.scope.requestAnimationFrame(step);
  });
  assert.equal(steps, 25);
  assert.equal(w.asked.length, 0);
  giveBack();
});

test('cancel: ours is dropped, the display\u2019s own handle goes to the display', async () => {
  const w = hiddenWindow();
  const giveBack = framesOnDemand(w.scope);
  let ran = false;
  const handle = w.scope.requestAnimationFrame(() => (ran = true));
  w.scope.cancelAnimationFrame(handle);
  w.scope.cancelAnimationFrame(41);
  await aTurn();
  assert.equal(ran, false);
  assert.deepEqual(w.cancelled, [41]);
  giveBack();
});

test('letting go gives the display its functions back, and any callback still waiting', async () => {
  const w = hiddenWindow();
  const giveBack = framesOnDemand(w.scope);
  assert.notEqual(w.scope.requestAnimationFrame, w.request);
  let ran = false;
  const late = () => (ran = true);
  w.scope.requestAnimationFrame(late);
  giveBack();
  assert.equal(w.scope.requestAnimationFrame, w.request);
  assert.equal(w.scope.cancelAnimationFrame, w.cancel);
  assert.deepEqual(w.asked, [late], 'a render that outlived its deadline still gets its frame, from the display');
  await aTurn();
  assert.equal(ran, false, 'and not a second one from us');
  giveBack();
  assert.equal(w.scope.requestAnimationFrame, w.request, 'letting go twice changes nothing');
});

test('two holds at once: the display waits for the last to let go, in either order', async () => {
  const w = hiddenWindow();
  const first = framesOnDemand(w.scope);
  const second = framesOnDemand(w.scope);
  first();
  let ran = 0;
  w.scope.requestAnimationFrame(() => (ran += 1));
  await aTurn();
  assert.equal(ran, 1, 'still on demand while one hold is left');
  assert.equal(w.asked.length, 0);
  second();
  assert.equal(w.scope.requestAnimationFrame, w.request);
  const again = framesOnDemand(w.scope);
  w.scope.requestAnimationFrame(() => (ran += 1));
  await aTurn();
  assert.equal(ran, 2, 'and a later hold starts clean');
  again();
  assert.equal(w.scope.requestAnimationFrame, w.request);
});
