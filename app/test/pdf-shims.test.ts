// pdf-shims.ts against the real built-ins. Node has all three, so each test
// takes them away first -- which is the webview of macOS 13.3 to 14.3 as far
// as pdf.js can tell -- and holds the stand-ins to what the real ones do.
// The older-than-that check and its message live in pdf-extract.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installPdfShims } from '../src/engine/pdf-shims.ts';
import { canReadPdfs, tooOldForPdfs } from '../src/engine/pdf-extract.ts';

type Moving = ArrayBuffer & { transfer(n?: number): Moving; transferToFixedLength(n?: number): Moving; resizable: boolean; maxByteLength: number };
type WithResolvers = { withResolvers<T>(): { promise: Promise<T>; resolve(v: T): void; reject(e: unknown): void } };
const Sized = ArrayBuffer as unknown as new (length: number, options?: { maxByteLength?: number }) => Moving;
const bytes = (buf: ArrayBuffer) => [...new Uint8Array(buf)];
const filled = (buf: Moving, values: number[]) => (new Uint8Array(buf).set(values), buf);

const SPOTS: [object, string][] = [
  [Promise, 'withResolvers'],
  [ArrayBuffer.prototype, 'transfer'],
  [ArrayBuffer.prototype, 'transferToFixedLength'],
];

async function onOlderWebKit(run: () => void | Promise<void>): Promise<void> {
  const real = SPOTS.map(([owner, name]) => Object.getOwnPropertyDescriptor(owner, name)!);
  for (const [owner, name] of SPOTS) delete (owner as Record<string, unknown>)[name];
  try {
    assert.deepEqual(installPdfShims(), ['withResolvers', 'transfer', 'transferToFixedLength']);
    await run();
  } finally {
    SPOTS.forEach(([owner, name], i) => Object.defineProperty(owner, name, real[i]!));
  }
}

test('where the built-ins exist, nothing is replaced', () => {
  const before = SPOTS.map(([owner, name]) => (owner as Record<string, unknown>)[name]);
  assert.deepEqual(installPdfShims(), []);
  assert.deepEqual(SPOTS.map(([owner, name]) => (owner as Record<string, unknown>)[name]), before);
});

test('Promise.withResolvers: one promise, settled from outside either way', async () => {
  await onOlderWebKit(async () => {
    const P = Promise as unknown as WithResolvers;
    const kept = P.withResolvers<number>();
    kept.resolve(7);
    assert.equal(await kept.promise, 7);
    const broken = P.withResolvers<number>();
    broken.reject(new Error('no'));
    await assert.rejects(broken.promise, /no/);
    assert.ok(kept.promise instanceof Promise);
  });
});

test('transferToFixedLength trims to the length asked for and detaches the source, as pdf.js uses it', async () => {
  await onOlderWebKit(() => {
    const source = filled(new Sized(8), [1, 2, 3, 4, 5, 6, 7, 8]);
    const out = source.transferToFixedLength(3);
    assert.deepEqual(bytes(out), [1, 2, 3]);
    assert.equal(source.byteLength, 0, 'the source is detached');
    assert.throws(() => new Uint8Array(source), TypeError, 'and can no longer be viewed');
    assert.equal(out.resizable, false);
  });
});

test('transfer: the same bytes at the same length, zeros past the end when longer', async () => {
  await onOlderWebKit(() => {
    const same = filled(new Sized(4), [9, 8, 7, 6]);
    assert.deepEqual(bytes(same.transfer()), [9, 8, 7, 6]);
    assert.equal(same.byteLength, 0);
    const grown = filled(new Sized(2), [5, 5]);
    assert.deepEqual(bytes(grown.transfer(4)), [5, 5, 0, 0]);
    assert.equal(grown.byteLength, 0);
  });
});

test('a resizable buffer stays resizable through transfer and comes out fixed from transferToFixedLength', async () => {
  await onOlderWebKit(() => {
    const kept = filled(new Sized(4, { maxByteLength: 16 }), [1, 2, 3, 4]).transfer(2);
    assert.deepEqual([bytes(kept), kept.resizable, kept.maxByteLength], [[1, 2], true, 16]);
    const fixed = filled(new Sized(4, { maxByteLength: 16 }), [1, 2, 3, 4]).transferToFixedLength();
    assert.deepEqual([bytes(fixed), fixed.resizable], [[1, 2, 3, 4], false]);
  });
});

test('the stand-ins agree with the real built-ins on the same calls', async () => {
  const calls = (): unknown[] => {
    const a = filled(new Sized(6), [1, 2, 3, 4, 5, 6]);
    const b = filled(new Sized(3), [7, 8, 9]);
    const c = filled(new Sized(4, { maxByteLength: 8 }), [1, 1, 2, 2]);
    const out = [a.transferToFixedLength(4), b.transfer(5), c.transferToFixedLength(2)];
    return [...out.map((buf) => [bytes(buf), buf.resizable]), a.byteLength, b.byteLength, c.byteLength];
  };
  const real = calls();
  let standIn: unknown[] = [];
  await onOlderWebKit(() => {
    standIn = calls();
  });
  assert.deepEqual(standIn, real);
});

test('canReadPdfs: Array.fromAsync is the sign of a webview that can load pdf.js', () => {
  assert.equal(canReadPdfs(), true, 'Node has it, as every webview from WebKit 16.4 does');
  assert.equal(canReadPdfs({ Array: { from: Array.from } }), false, 'macOS 13.2 and older');
});

test('tooOldForPdfs names the macOS to reach on a Mac, and never leaves the person without a way on', () => {
  const mac = tooOldForPdfs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)');
  assert.match(mac, /needs macOS 13\.3 or later/);
  const other = tooOldForPdfs('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)');
  assert.doesNotMatch(other, /macOS/);
  for (const message of [mac, other]) assert.match(message, /images or text files instead of a PDF\.$/);
});
