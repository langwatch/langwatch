/**
 * @vitest-environment node
 * @see modules/ops/specs/usage-report-online-evaluations.feature
 */
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import type {
  OnlineRunTallyQuery,
  OnlineRunTallyRow,
} from "../../../../repositories/monitor-performance.repository.ts";
import { OnlineEvaluationUsageService } from "../online-evaluation-usage.service.ts";

const SINCE = 1_800_000_000_000;

function usageOver(rowsByProject: Record<string, OnlineRunTallyRow[]>) {
  const queries: OnlineRunTallyQuery[] = [];
  const service = OnlineEvaluationUsageService.create({
    monitors: {
      list: async ({ projectId }) =>
        (projectId in rowsByProject
          ? [{ id: `${projectId}-monitor` }]
          : []) as MonitorWithEvaluator[],
    },
    repository: {
      findOnlineRunTallies: async (query) => {
        queries.push(query);
        return rowsByProject[query.tenantId] ?? [];
      },
    },
  });
  return { service, queries };
}

describe("given online runs that recorded no engine", () => {
  describe("when they are counted for the usage report", () => {
    /** @scenario "A run that recorded no engine counts under the one its evaluator type runs on" */
    it("counts each under the kind its evaluator type runs on, a workflow under other", async () => {
      const { service } = usageOver({
        "project-1": [
          { engine: null, evaluatorType: "langevals/llm_boolean", runs: 4, errors: 3, skipped: 6 },
          {
            engine: "llm_judge",
            evaluatorType: "langevals/llm_score",
            runs: 1,
            errors: 0,
            skipped: 1,
          },
          { engine: null, evaluatorType: "workflow", runs: 2, errors: 1, skipped: 0 },
        ],
        "project-2": [{ engine: null, evaluatorType: "code/abc", runs: 5, errors: 0, skipped: 0 }],
      });

      const usage = await service.countUsage({
        projectIds: ["project-1", "project-2"],
        since: SINCE,
      });

      expect(usage).toEqual({
        runs: 12,
        errors: 4,
        skipped: 7,
        byEngine: {
          llm_judge: { runs: 5, errors: 3, skipped: 7 },
          other: { runs: 2, errors: 1, skipped: 0 },
          code: { runs: 5, errors: 0, skipped: 0 },
        },
      });
    });
  });
});

describe("given two projects, only one of them with an online evaluation", () => {
  describe("when their runs are counted for the usage report", () => {
    /** @scenario "Each project is read once, with the online evaluations it still has" */
    it("reads each project once, naming the online evaluations it still has", async () => {
      const { service, queries } = usageOver({ "project-1": [] });

      const usage = await service.countUsage({
        projectIds: ["project-1", "project-empty", "project-1"],
        since: SINCE,
      });

      expect(queries).toEqual([
        { tenantId: "project-1", evaluatorIds: ["project-1-monitor"], since: SINCE },
        { tenantId: "project-empty", evaluatorIds: [], since: SINCE },
      ]);
      expect(usage).toEqual({ runs: 0, errors: 0, skipped: 0, byEngine: {} });
    });
  });
});
