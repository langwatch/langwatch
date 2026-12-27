/** Spec: specs/self-hosting/connected-services/usage-report.feature */
import {
  DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_MS,
  type QueryRequest,
} from "@langwatch/clickhouse-client";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { describe, expect, it } from "vitest";

import { ClickHouseEvalResultsRepository } from "../clickhouse.eval-results.repository.ts";
import { ClickHouseInstantEvalJudgmentsRepository } from "../clickhouse.instant-eval-judgments.repository.ts";
import { ClickHouseInstantEvalRunRepository } from "../clickhouse.instant-eval-run.repository.ts";
import { ClickHouseInstantEvalSession } from "../clickhouse.instant-eval-session.store.ts";

/** The routed client the process composes, keeping every statement it is sent. */
function recordingClient() {
  const sent: QueryRequest[] = [];
  const clickhouse = clickHouseQueryClientDouble({
    async query(request: QueryRequest): Promise<{ rows: unknown[] }> {
      sent.push(request);
      return { rows: [{ Total: "0", FirstMs: "0" }] };
    },
  });
  return { sent, clickhouse };
}

const secondsOf = (request: QueryRequest) => Number(request.settings?.max_execution_time);

describe("The Instant Eval usage counts", () => {
  describe("when the usage report counts a project", () => {
    /** @scenario "Every ClickHouse count of the report ends on its own time limit" */
    it("limits every statement below the request timeout and never retries that limit", async () => {
      const { sent, clickhouse } = recordingClient();
      const resolveClient = async (tenantId: string) =>
        new ClickHouseInstantEvalSession(clickhouse, tenantId);
      const counted = { projectIds: ["project-1"] };

      await ClickHouseInstantEvalRunRepository.create({ resolveClient }).countUsage(counted);
      await ClickHouseInstantEvalJudgmentsRepository.create({
        resolveClient,
        clickhouse,
      }).countUsage(counted);
      await ClickHouseEvalResultsRepository.create({ resolveClient }).countJudged(counted);

      expect(sent).toHaveLength(4);
      for (const request of sent) {
        expect(secondsOf(request) * 1_000).toBeLessThan(DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_MS);
        expect(request.retryOnTimeout).toBe(false);
      }
    });
  });
});
