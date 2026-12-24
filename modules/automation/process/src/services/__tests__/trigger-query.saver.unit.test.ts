/**
 * @vitest-environment node
 * The person who saves a query is refused the cost they may not see, though the project's own
 * runs read it. @see specs/trigger-query.feature
 */
import type { AnalyticsApi, LangWatchQLStatementSaver } from "@langwatch/analytics-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { TriggerQueryService } from "../trigger-query.service.ts";

const PROJECT = "project-1";
const COST_QUERY = "SELECT TraceId FROM traces WHERE TotalCost > 1";
const COST_REFUSED = {
  code: "GATED_COLUMN",
  message: "column TotalCost is hidden",
  missingGates: ["cost:view"],
};

/** Analytics hides cost from everyone but `costReader`, as it does for a saver. */
function queriesWithCostFor(costReader: string) {
  const describeLangWatchQLStatement: AnalyticsApi["describeLangWatchQLStatement"] = async ({
    saver,
  }) =>
    saver && "userId" in saver && saver.userId !== costReader
      ? { valid: false, issues: [COST_REFUSED] }
      : {
          valid: true,
          view: "traces",
          conditions: [
            {
              text: "TotalCost > 1",
              expression: {
                kind: "call",
                name: "greater",
                arguments: [
                  { kind: "column", name: "TotalCost" },
                  { kind: "literal", value: 1 },
                ],
              },
            },
          ],
          selections: [{ text: "TraceId", alias: null, appFunction: null }],
          parameters: [],
          hasLimit: false,
        };
  return TriggerQueryService.create({
    analytics: createApiFixture<AnalyticsApi>({ describeLangWatchQLStatement }),
    monitors: createApiFixture<MonitorApi>({}),
    triggers: { findAllByProjectId: async () => [] },
    flag: { isOn: async () => true, readState: async () => "on" },
  });
}

describe("given a query that reads trace cost", () => {
  const queries = queriesWithCostFor("user-with-cost");
  const planFor = (saver: LangWatchQLStatementSaver | null) =>
    queries.planFor({ projectId: PROJECT, query: COST_QUERY, monitorId: null, saver });

  /** @scenario "A query that reads cost is refused to a member who may not see cost" */
  it("refuses the save and the editor's reading for a member who may not see cost", async () => {
    const saver = { userId: "user-without-cost" };

    await expect(planFor(saver)).rejects.toMatchObject({ code: "trigger_query_invalid" });
    expect(await queries.describe({ projectId: PROJECT, query: COST_QUERY, saver })).toEqual({
      valid: false,
      issues: [COST_REFUSED],
    });
    await expect(planFor({ userId: "user-with-cost" })).resolves.toMatchObject({
      query: COST_QUERY,
    });
  });

  it("plans a copy the platform makes without asking about a person", async () => {
    await expect(planFor(null)).resolves.toMatchObject({ query: COST_QUERY });
  });
});
