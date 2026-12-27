/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { describe, expect, it, vi } from "vitest";

import { PiiPatternCacheService } from "../pii-pattern-cache.service.ts";

const matcher = () => ({ findNext: () => [] });

describe("PiiPatternCacheService", () => {
  /** @scenario "A rule's patterns are compiled once" */
  it("compiles a pattern once, and apart from the same one ignoring case", () => {
    const compile = vi.fn(matcher);
    const cache = PiiPatternCacheService.create({ compile });
    const first = cache.compile({ source: "Contact:", ignoreCase: false });

    expect(cache.compile({ source: "Contact:", ignoreCase: false })).toBe(first);
    expect(cache.compile({ source: "Contact:", ignoreCase: true })).not.toBe(first);
    expect(compile).toHaveBeenCalledTimes(2);
  });

  /** @scenario "A rule's patterns are compiled once" */
  it("drops the pattern used longest ago", () => {
    const compile = vi.fn(matcher);
    const cache = PiiPatternCacheService.create({ compile, maxPatterns: 2 });
    for (const source of ["a", "b", "a", "c", "a"]) cache.compile({ source, ignoreCase: false });
    expect(compile).toHaveBeenCalledTimes(3);

    cache.compile({ source: "b", ignoreCase: false });
    expect(compile).toHaveBeenCalledTimes(4);
  });
});
