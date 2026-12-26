// The built-ins pdf.js's legacy build calls but does not carry. That build
// fills in what WebKit 26.2 added, yet not these, which arrived in WebKit 17.4
// (macOS 14.4): on anything older, extract stopped at "Promise.withResolvers
// is not a function", and past that at "transferToFixedLength is not a
// function" while pdf.js packed a page's fonts. With both here, pdf.js runs
// down to the oldest WebKit that can read its syntax, 16.4 (macOS 13.3).
//
// Importing this file installs them: the worker's entry (pdf-worker.ts) needs
// them in place before pdf.js's own module runs, and only an earlier import
// runs before another import.

type Resolvers<T> = { promise: Promise<T>; resolve: (value: T | PromiseLike<T>) => void; reject: (reason?: unknown) => void };
type Resizable = ArrayBuffer & { resizable?: boolean; maxByteLength?: number };

// The buffer's bytes in a new buffer of `length`, and the old one detached --
// structuredClone with a transfer list is what detaches (WebKit 15.4). A
// fixed-length result from a resizable buffer is a copy either way.
function moved(buf: Resizable, newLength: unknown, fixed: boolean): ArrayBuffer {
  const length = newLength === undefined ? buf.byteLength : Math.max(0, Math.trunc(Number(newLength)) || 0);
  const resizable = buf.resizable === true;
  if (length === buf.byteLength && !(fixed && resizable)) return structuredClone(buf, { transfer: [buf] });
  const Sized = ArrayBuffer as unknown as new (length: number, options?: { maxByteLength?: number }) => ArrayBuffer;
  const out = resizable && !fixed ? new Sized(length, { maxByteLength: buf.maxByteLength }) : new ArrayBuffer(length);
  new Uint8Array(out).set(new Uint8Array(buf, 0, Math.min(length, buf.byteLength)));
  structuredClone(buf, { transfer: [buf] });
  return out;
}

/** Adds what is missing, and says what it added. Nothing on a webview that has them. */
export function installPdfShims(): string[] {
  const added: string[] = [];
  const define = (owner: object, name: string, value: unknown): void => {
    if (name in owner) return;
    Object.defineProperty(owner, name, { value, writable: true, configurable: true });
    added.push(name);
  };
  define(Promise, 'withResolvers', function withResolvers<T>(this: PromiseConstructor): Resolvers<T> {
    let resolve!: Resolvers<T>['resolve'];
    let reject!: Resolvers<T>['reject'];
    const promise = new this<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  });
  define(ArrayBuffer.prototype, 'transfer', function transfer(this: ArrayBuffer, newLength?: number): ArrayBuffer {
    return moved(this, newLength, false);
  });
  define(ArrayBuffer.prototype, 'transferToFixedLength', function transferToFixedLength(this: ArrayBuffer, newLength?: number): ArrayBuffer {
    return moved(this, newLength, true);
  });
  return added;
}

installPdfShims();
