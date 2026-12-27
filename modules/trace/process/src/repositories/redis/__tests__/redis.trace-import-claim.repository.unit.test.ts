/**
 * The import door's claim over Redis: one key a trace, half an hour at most.
 * @vitest-environment node
 */
import { memoryRedisDouble, memoryRedisStore } from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it } from "vitest";

import { RedisTraceImportClaimRepository } from "../redis.trace-import-claim.repository.ts";

type Script = NonNullable<NonNullable<Parameters<typeof memoryRedisDouble>[0]>["script"]>;

const silent = { warn: () => undefined };
const projectId = "project-1";
const down = async () => {
  throw new Error("redis down");
};

function claimsOver(script: Script = {}) {
  const store = memoryRedisStore();
  const connection = memoryRedisDouble({ store, script });
  return { store, claims: RedisTraceImportClaimRepository.create({ connection, logger: silent }) };
}

describe("RedisTraceImportClaimRepository", () => {
  describe("given traces no request has sent", () => {
    it("holds each for the request that asks first", async () => {
      const { claims } = claimsOver();

      await expect(claims.claim({ projectId, claimIds: ["a", "b"] })).resolves.toEqual([
        "free",
        "free",
      ]);
      await expect(claims.claim({ projectId, claimIds: ["b", "c"] })).resolves.toEqual([
        "sending",
        "free",
      ]);
    });
  });

  describe("given traces an earlier request queued", () => {
    it("answers how far each came, under one key a trace", async () => {
      const { store, claims } = claimsOver();
      await claims.claim({ projectId, claimIds: ["a", "b"] });
      await claims.mark({ projectId, claimIds: ["a"], as: "queued" });
      await claims.mark({ projectId, claimIds: ["b"], as: "spans_queued" });

      await expect(claims.claim({ projectId, claimIds: ["a", "b"] })).resolves.toEqual([
        "queued",
        "spans_queued",
      ]);
      expect([...store.strings.keys()]).toEqual([
        "trace_import:project-1:a",
        "trace_import:project-1:b",
      ]);
    });
  });

  describe("given a trace that was let go", () => {
    it("is free again", async () => {
      const { claims } = claimsOver();
      await claims.claim({ projectId, claimIds: ["a"] });
      await claims.release({ projectId, claimIds: ["a"] });

      await expect(claims.claim({ projectId, claimIds: ["a"] })).resolves.toEqual(["free"]);
    });
  });

  describe("given a Redis that fails every call", () => {
    /** @scenario "An import works when Redis does not answer" */
    it("leaves each trace free, and answers no memory use", async () => {
      const { claims } = claimsOver({ set: down, get: down, del: down, info: down });

      await expect(claims.claim({ projectId, claimIds: ["a"] })).resolves.toEqual(["free"]);
      await claims.mark({ projectId, claimIds: ["a"], as: "queued" });
      await claims.release({ projectId, claimIds: ["a"] });
      await expect(claims.getMemoryUse()).resolves.toBe(0);
    });
  });

  describe("when asked how much of its memory Redis uses", () => {
    it.each([
      ["the share of its limit", "# Memory\r\nused_memory:900\r\nmaxmemory:1000\r\n", 0.9],
      ["none without a limit", "# Memory\r\nused_memory:900\r\nmaxmemory:0\r\n", 0],
    ])("answers %s", async (_, info, share) => {
      const { claims } = claimsOver({ info: async () => info });

      await expect(claims.getMemoryUse()).resolves.toBe(share);
    });
  });
});
