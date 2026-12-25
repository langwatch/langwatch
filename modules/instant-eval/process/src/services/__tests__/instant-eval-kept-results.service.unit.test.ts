/** Spec: modules/trace/specs/trace-removal.feature */
import { describe, expect, it } from "vitest";

import { InstantEvalKeptResultsService } from "../instant-eval-kept-results.service.ts";

const row = (TenantId: string, TraceId: string) => ({ TenantId, TraceId });

function keeping({ failures = 0 }: { failures?: number } = {}) {
  const inserted: ReturnType<typeof row>[] = [];
  let failuresLeft = failures;
  const results = InstantEvalKeptResultsService.create({
    traces: {
      findErasedTraceIds: async ({ projectId, traceIds }) => {
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          throw new Error("the removal store is unreachable");
        }
        return projectId === "project-1" ? traceIds.filter((id) => id === "trace-erased") : [];
      },
    },
    rows: {
      insert: async (records: readonly ReturnType<typeof row>[]) => {
        inserted.push(...records);
      },
    },
    retryDelaysMs: [0, 0],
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
      it("throws and stores nothing once every try failed", async () => {
        const { results, inserted } = keeping({ failures: 3 });

        await expect(results.insert([row("project-1", "trace-kept")])).rejects.toThrow(
          "unreachable",
        );
        expect(inserted).toEqual([]);
      });

      it("asks again and keeps it when a later try answers, still without the deleted trace's", async () => {
        const { results, inserted } = keeping({ failures: 2 });

        await results.insert([row("project-1", "trace-erased"), row("project-1", "trace-kept")]);

        expect(inserted).toEqual([row("project-1", "trace-kept")]);
      });
    });
  });
});
