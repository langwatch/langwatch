/** @vitest-environment jsdom */
import { runInThisContext } from "node:vm";

import { describe, expect, it } from "vitest";

import "../vm-context-globals.ts";

const main = runInThisContext("globalThis") as typeof globalThis;

describe("a file in a vm context", () => {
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
      itself: undefined as unknown,
    };
    value.itself = value;

    const copy = structuredClone(value);

    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    expect(copy.list).toBeInstanceOf(Array);
    expect(copy.map).toBeInstanceOf(Map);
    expect(copy.first).not.toBe(shared);
    expect(copy.first).toBe(copy.second);
    expect(copy.itself).toBe(copy);
    expect([...copy.bytes]).toEqual([1, 2]);
    expect(copy.list).toEqual([1, { deep: true }]);
    expect(() => structuredClone({ run: () => undefined })).toThrow(/could not be cloned/);
  });
});
