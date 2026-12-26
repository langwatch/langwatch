/**
 * @vitest-environment node
 * What the erased-trace gate costs the ingest path: one probe per tenant while it holds no
 * erasure, a lookup per batch once it does, and admission when the store cannot answer (ADR-217).
 */
import { TRACE_ERASURE_OWNER_DELAY_MS } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MemoryTraceRemovalRepository } from "../../../../repositories/memory/memory.trace-removal.repository.ts";
import type { TraceRemovalRow } from "../../rules/trace-removal.rules.ts";
import { NO_ERASURES_TTL_MS, TraceErasedIngestService } from "../trace-erased-ingest.service.ts";

class CountingRemovals extends MemoryTraceRemovalRepository {
  probes = 0;
  lookups = 0;
  failing = false;

  override async hasErasedTraces(params: { tenantId: string }): Promise<boolean> {
    this.probes += 1;
    if (this.failing) throw new Error("ClickHouse is unreachable");
    return super.hasErasedTraces(params);
  }

  override async findErasedTraceIds(params: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<Set<string>> {
    this.lookups += 1;
    if (this.failing) throw new Error("ClickHouse is unreachable");
    return super.findErasedTraceIds(params);
  }
}

function deletedRow(traceId: string): TraceRemovalRow {
  return {
    tenantId: "project-1",
    traceId,
    state: "deleted",
    occurredAt: 0,
    removedAt: 0,
    removedByUserId: "user-ana",
    eraseAt: null,
    requestId: "traceerasure_1",
    updatedAt: 0,
  };
}

function gate() {
  const removals = new CountingRemovals();
  let now = 1_000;
  const erasures = TraceErasedIngestService.create({ removals, now: () => now });
  return {
    removals,
    erasures,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const ask = (erasures: TraceErasedIngestService, traceIds: string[]) =>
  erasures.erasedTraceIds({ tenantId: "project-1", traceIds });

describe("TraceErasedIngestService", () => {
  describe("given a project that never erased a trace", () => {
    it("probes once per window and never looks up the batch's trace ids", async () => {
      const { removals, erasures, advance } = gate();

      await ask(erasures, ["trace-a"]);
      await ask(erasures, ["trace-b"]);
      advance(NO_ERASURES_TTL_MS);
      await ask(erasures, ["trace-c"]);

      expect(removals.probes).toBe(2);
      expect(removals.lookups).toBe(0);
    });
  });

  describe("given a project's first erasure, while its last answer is still believed", () => {
    it("answers the erased trace before any owner starts erasing", async () => {
      const { removals, erasures, advance } = gate();
      await ask(erasures, ["trace-gone"]);
      await removals.insertRows({ tenantId: "project-1", rows: [deletedRow("trace-gone")] });

      advance(TRACE_ERASURE_OWNER_DELAY_MS);

      expect([...(await ask(erasures, ["trace-gone"]))]).toEqual(["trace-gone"]);
    });
  });

  describe("given a project with an erased trace", () => {
    it("answers the erased ids of each batch and remembers the project for good", async () => {
      const { removals, erasures, advance } = gate();
      await removals.insertRows({ tenantId: "project-1", rows: [deletedRow("trace-gone")] });

      const first = await ask(erasures, ["trace-gone", "trace-new"]);
      advance(NO_ERASURES_TTL_MS * 10);
      const second = await ask(erasures, ["trace-new"]);

      expect([...first]).toEqual(["trace-gone"]);
      expect(second.size).toBe(0);
      expect(removals.probes).toBe(1);
      expect(removals.lookups).toBe(2);
    });
  });

  describe("given another module that asks before its own late write", () => {
    /** @scenario Another module's late write learns of a deletion at once */
    it("answers a trace deleted a moment after it was found present", async () => {
      const { removals, erasures } = gate();
      await removals.insertRows({ tenantId: "project-1", rows: [deletedRow("trace-old")] });
      const lookup = { tenantId: "project-1", traceIds: ["trace-gone"] };
      const orThrow = { ...lookup, throwOnFailure: true };
      expect((await erasures.currentErasedTraceIds(lookup)).size).toBe(0);
      expect((await erasures.currentErasedTraceIds(orThrow)).size).toBe(0);
      expect((await ask(erasures, ["trace-gone"])).size).toBe(0);

      await removals.insertRows({ tenantId: "project-1", rows: [deletedRow("trace-gone")] });

      expect([...(await erasures.currentErasedTraceIds(lookup))]).toEqual(["trace-gone"]);
      expect([...(await erasures.currentErasedTraceIds(orThrow))]).toEqual(["trace-gone"]);
    });

    it("throws when asked to and the store cannot answer", async () => {
      const { removals, erasures } = gate();
      removals.failing = true;
      const lookup = { tenantId: "project-1", traceIds: ["trace-a"], throwOnFailure: true };

      await expect(erasures.currentErasedTraceIds(lookup)).rejects.toThrow(/./);
    });

    it("admits the data when the store cannot answer", async () => {
      const { removals, erasures } = gate();
      removals.failing = true;

      const answer = await erasures.currentErasedTraceIds({
        tenantId: "project-1",
        traceIds: ["trace-a"],
      });

      expect(answer.size).toBe(0);
    });
  });

  describe("given a trace of such a project, written several times in a row", () => {
    it("looks it up once per window, and again once an erasure of it could begin", async () => {
      const { removals, erasures, advance } = gate();
      await removals.insertRows({ tenantId: "project-1", rows: [deletedRow("trace-gone")] });

      for (let write = 0; write < 5; write += 1) await ask(erasures, ["trace-busy"]);
      expect(removals.lookups).toBe(1);

      await removals.insertRows({ tenantId: "project-1", rows: [deletedRow("trace-busy")] });
      advance(NO_ERASURES_TTL_MS);
      expect([...(await ask(erasures, ["trace-busy"]))]).toEqual(["trace-busy"]);
    });
  });

  describe("when the store cannot answer", () => {
    it("admits the spans and asks again next time", async () => {
      const { removals, erasures } = gate();
      await removals.insertRows({ tenantId: "project-1", rows: [deletedRow("trace-gone")] });
      removals.failing = true;

      const erased = await ask(erasures, ["trace-gone"]);
      removals.failing = false;
      const retried = await ask(erasures, ["trace-gone"]);

      expect(erased.size).toBe(0);
      expect([...retried]).toEqual(["trace-gone"]);
    });
  });

  describe("when a check must not miss an erasure", () => {
    it("asks the store past a remembered no, and fails when the store cannot answer", async () => {
      const { removals, erasures } = gate();
      await erasures.erasedTraceIds({ tenantId: "project-1", traceIds: ["trace-gone"] });
      await removals.insertRows({ tenantId: "project-1", rows: [deletedRow("trace-gone")] });

      const confirmed = await erasures.confirmedErasedTraceIds({
        tenantId: "project-1",
        traceIds: ["trace-gone"],
      });
      removals.failing = true;

      expect([...confirmed]).toEqual(["trace-gone"]);
      await expect(
        erasures.confirmedErasedTraceIds({ tenantId: "project-1", traceIds: ["trace-gone"] }),
      ).rejects.toThrow("ClickHouse is unreachable");
    });
  });
});
