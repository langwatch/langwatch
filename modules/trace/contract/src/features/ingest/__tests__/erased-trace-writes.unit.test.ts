/** Spec: modules/trace/specs/trace-removal.feature */
import { describe, expect, it } from "vitest";

import { admitEventsOfKeptTraces, type ErasedTraceLookup } from "../erased-trace-writes.ts";

const PROJECT = "project-1";

function lookup({ fails = false }: { fails?: boolean } = {}) {
  const asked: Parameters<ErasedTraceLookup["findErasedTraceIds"]>[0][] = [];
  const traces: ErasedTraceLookup = {
    findErasedTraceIds: async (input) => {
      asked.push(input);
      if (fails) throw new Error("the removal store is unreachable");
      return input.traceIds.filter((traceId) => traceId === "trace-erased");
    },
  };
  return { asked, admit: admitEventsOfKeptTraces(traces) };
}

describe("an owner's admission of events that name their traces", () => {
  describe("given one trace of the project was deleted forever", () => {
    describe("when a batch names it once, among others, and not at all", () => {
      /** @scenario Another owner's late event of a deleted trace is not written */
      it("keeps the events that do not name it, for one lookup that throws when it fails", async () => {
        const { admit, asked } = lookup();
        const kept = [
          { id: "names-another", data: { traceId: "trace-kept" } },
          { id: "names-none", data: { traceId: null } },
          { id: "has-no-data", data: undefined },
        ];

        const admitted = await admit({
          tenantId: PROJECT,
          events: [
            { id: "names-it", data: { traceId: "trace-erased" } },
            { id: "names-it-among-others", data: { traceIds: ["trace-kept", "trace-erased"] } },
            ...kept,
          ],
        });

        expect(admitted).toEqual(kept);
        expect(asked).toEqual([
          {
            projectId: PROJECT,
            traceIds: ["trace-erased", "trace-kept"],
            throwOnFailure: true,
          },
        ]);
      });
    });

    describe("when no event names a trace", () => {
      it("asks nothing", async () => {
        const { admit, asked } = lookup();
        const events = [{ data: { runId: "run-1" } }];

        expect(await admit({ tenantId: PROJECT, events })).toEqual(events);
        expect(asked).toEqual([]);
      });
    });
  });

  describe("given the record of deleted traces cannot be read", () => {
    describe("when an event names a trace", () => {
      /** @scenario Another owner's late write waits while the deleted traces cannot be read */
      it("throws, so the job is retried", async () => {
        const { admit } = lookup({ fails: true });

        await expect(
          admit({ tenantId: PROJECT, events: [{ data: { traceId: "trace-kept" } }] }),
        ).rejects.toThrow("unreachable");
      });
    });
  });
});
