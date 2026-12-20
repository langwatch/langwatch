import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type {
  EvaluationClickHouseClient,
  EvaluationClickHouseQuery,
} from "../clickhouse.evaluation-session.store.ts";
import { ClickHouseEvaluationStuckRunRepository } from "../evaluation-stuck-run.repository.ts";

const NOW = Date.UTC(2026, 11, 19, 12);

/** A server that answers the shared placement and refuses the private one. */
function serverRefusingPrivate(): {
  client: EvaluationClickHouseClient;
  reads: EvaluationClickHouseQuery[];
} {
  const reads: EvaluationClickHouseQuery[] = [];
  const client = createApiFixture<EvaluationClickHouseClient>({
    query: async (input) => {
      reads.push(input);
      if (input.organizationId !== undefined) throw new Error("private server unreachable");
      return {
        json: async <T>() =>
          [
            {
              TenantId: "project-shared",
              EvaluationId: "evaluation-1",
              TraceId: "trace-1",
              Status: "in_progress",
              UpdatedAtMs: String(NOW - 7 * 3_600_000),
            },
          ] as T[],
      };
    },
  });
  return { client, reads };
}

describe("the ClickHouse stuck-run read", () => {
  describe("given a private placement whose server refuses the read", () => {
    /** @scenario "One ClickHouse server that cannot be read does not stop the sweep" */
    it("still answers the shared server's unfinished runs", async () => {
      const { client, reads } = serverRefusingPrivate();
      const repository = ClickHouseEvaluationStuckRunRepository.create({
        resolveClient: async () => client,
        privateOrganizations: () => ["organization-private"],
      });

      const page = await repository.findStuck({
        updatedAfterMs: NOW - 72 * 3_600_000,
        updatedBeforeMs: NOW - 6 * 3_600_000,
        limit: 10,
      });

      expect(page.runs).toEqual([
        {
          tenantId: "project-shared",
          evaluationId: "evaluation-1",
          traceId: "trace-1",
          status: "in_progress",
          updatedAtMs: NOW - 7 * 3_600_000,
        },
      ]);
      expect(page.everyPlacementRead).toBe(false);
      expect(reads).toHaveLength(2);
      expect(reads.every((read) => read.SKIP_TENANT_CHECK === true)).toBe(true);
    });
  });
});
