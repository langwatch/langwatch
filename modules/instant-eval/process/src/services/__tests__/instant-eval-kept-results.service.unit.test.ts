/** Spec: modules/trace/specs/trace-removal.feature */
import { describe, expect, it } from "vitest";

import { InstantEvalKeptResultsService } from "../instant-eval-kept-results.service.ts";

const row = (TenantId: string, TraceId: string) => ({ TenantId, TraceId });

function keeping({ fails = false }: { fails?: boolean } = {}) {
  const inserted: ReturnType<typeof row>[] = [];
  const results = InstantEvalKeptResultsService.create({
    traces: {
      findErasedTraceIds: async ({ projectId, traceIds }) => {
        if (fails) throw new Error("the removal store is unreachable");
        return projectId === "project-1" ? traceIds.filter((id) => id === "trace-erased") : [];
      },
    },
    rows: {
      insert: async (records: readonly ReturnType<typeof row>[]) => {
        inserted.push(...records);
      },
    },
  });
  return { results, inserted };
}

describe("InstantEvalKeptResultsService", () => {
  describe("given one trace of a project was deleted while it was judged", () => {
    describe("when the judgments are kept", () => {
      /** @scenario An Instant Evals judgment that ends after its trace was deleted is not kept */
      it("keeps every judgment but the deleted trace's", async () => {
        const { results, inserted } = keeping();

        await results.insert([
          row("project-1", "trace-erased"),
          row("project-1", "trace-kept"),
          row("project-2", "trace-erased"),
        ]);

        expect(inserted).toEqual([
          row("project-1", "trace-kept"),
          row("project-2", "trace-erased"),
        ]);
      });
    });
  });

  describe("given the record of deleted traces cannot be read", () => {
    describe("when a judgment is kept", () => {
      /** @scenario Another owner's late write waits while the deleted traces cannot be read */
      it("throws and stores nothing", async () => {
        const { results, inserted } = keeping({ fails: true });

        await expect(results.insert([row("project-1", "trace-kept")])).rejects.toThrow(
          "unreachable",
        );
        expect(inserted).toEqual([]);
      });
    });
  });
});
