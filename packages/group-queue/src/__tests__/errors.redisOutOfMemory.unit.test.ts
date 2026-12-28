/**
 * @see ../errors.ts
 * @see ../../specs/redis-out-of-memory.feature
 */
import { describe, expect, it } from "vitest";

import { isRedisOutOfMemory } from "../errors.ts";

const OOM = "OOM command not allowed when used memory > 'maxmemory'.";

describe("isRedisOutOfMemory", () => {
  /** @scenario "A queue write refused for memory is told apart from other failures" */
  it("recognises the refusal directly and through a wrapped cause, and nothing else", () => {
    expect(isRedisOutOfMemory(new Error(OOM))).toBe(true);
    expect(
      isRedisOutOfMemory(new Error("send executeEvaluation failed", { cause: new Error(OOM) })),
    ).toBe(true);
    expect(isRedisOutOfMemory(new Error("connect ECONNREFUSED 10.0.0.1:6379"))).toBe(false);
    expect(isRedisOutOfMemory(OOM)).toBe(false);
  });
});
