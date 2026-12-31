/** @vitest-environment jsdom */
import { runInThisContext } from "node:vm";

import { describe, expect, it } from "vitest";

import "../vm-context-globals.ts";

const main = runInThisContext("globalThis") as typeof globalThis;

// Fast mode off runs no file in a vm context.
describe.skipIf(process.env.LANGWATCH_VITEST_FAST === "0")("a file in a vm context", () => {
  it("runs with objects other than the worker's", () => {
    expect(main.Object).not.toBe(Object);
    expect(main.structuredClone([])).not.toBeInstanceOf(Array);
  });

  /** @scenario "A file in a vm context finds the globals of a process of its own" */
  it("has every global of the worker", () => {
    const missing = Object.getOwnPropertyNames(main).filter((name) => !(name in globalThis));

    expect(missing).toEqual([]);
    expect(new ReadableStream()).toBeInstanceOf(ReadableStream);
    expect(crypto.subtle).toBe(main.crypto.subtle);
    expect(performance.getEntriesByType("mark")).toEqual([]);
  });

  /** @scenario "A file in a vm context finds the globals of a process of its own" */
  it("clones into objects of its own", () => {
    const shared = { at: new Date(0) };
    const value = {
      list: [1, { deep: true }],
      map: new Map([["a", new Set([shared])]]),
      first: shared,
      second: shared,
      bytes: new Uint8Array([1, 2]),
      lists: new Set([[1]]),
      failure: new TypeError("refused", { cause: new Date(0) }),
      pattern: /a/,
      itself: undefined as unknown,
    };
    value.itself = value;

    const copy = structuredClone(value);

    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    expect(copy.list).toBeInstanceOf(Array);
    expect(copy.map).toBeInstanceOf(Map);
    expect(copy.bytes).toBeInstanceOf(Uint8Array);
    expect(copy.bytes.buffer).toBeInstanceOf(ArrayBuffer);
    expect(copy.failure).toBeInstanceOf(TypeError);
    expect(copy.failure.cause).toBeInstanceOf(Date);
    expect(copy.pattern).toBeInstanceOf(RegExp);
    expect([...copy.lists][0]).toBeInstanceOf(Array);
    expect([...copy.map.values()][0]).toBeInstanceOf(Set);
    expect(copy.first).not.toBe(shared);
    expect(copy.first).toBe(copy.second);
    expect(copy.itself).toBe(copy);
    expect([...copy.bytes]).toEqual([1, 2]);
    expect(copy.list).toEqual([1, { deep: true }]);
    expect(() => structuredClone({ run: () => undefined })).toThrow(/could not be cloned/);
  });
});
