/**
 * @vitest-environment node
 * The person who saves a query is refused the cost they may not see, though the project's own
 * runs read it. @see specs/trigger-query.feature
 */
import type {
  AnalyticsApi,
  LangWatchQLStatementDescription,
  LangWatchQLStatementSaver,
} from "@langwatch/analytics-contract";
import { realStatementDescriber } from "@langwatch/analytics-process/testing";
import type { Trigger } from "@langwatch/automation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { followUpMonitor } from "../../__tests__/testing.ts";
import { triggerRow } from "../../transport/__tests__/automation-rest-redaction.fixture.ts";
import { TriggerQueryService } from "../trigger-query.service.ts";

const PROJECT = "project-1";
const COST_QUERY = "SELECT TraceId FROM traces WHERE TotalCost > 1";
const COST_REFUSED = {
  code: "GATED_COLUMN",
  message: "column TotalCost is hidden",
  missingGates: ["cost:view"],
};

const TOOLS_QUERY = "SELECT TraceId, llm_messages(TraceId) AS m FROM traces WHERE TotalCost > 1";
const TOOLS_REFUSED = {
  code: "APP_FUNCTION_GATED",
  message: "llm_messages reads tool calls",
  missingGates: ["tools"],
};

const DESCRIBED: LangWatchQLStatementDescription = {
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

/** Analytics hides cost from everyone but `costReader`, as it does for a saver. */
function queriesWithCostFor(costReader: string, stored: Partial<Trigger> = {}) {
  return queriesOver({
    stored,
    describeLangWatchQLStatement: async ({ saver }) =>
      saver && "userId" in saver && saver.userId !== costReader
        ? { valid: false, issues: [COST_REFUSED] }
        : DESCRIBED,
  });
}

function queriesOver({
  describeLangWatchQLStatement,
  stored,
}: Pick<AnalyticsApi, "describeLangWatchQLStatement"> & { stored: Partial<Trigger> }) {
  return TriggerQueryService.create({
    analytics: createApiFixture<AnalyticsApi>({ describeLangWatchQLStatement }),
    monitors: createApiFixture<MonitorApi>({
      findById: async ({ id }) => ({ ...followUpMonitor({ id }), evaluator: null }),
    }),
    triggers: {
      findAllByProjectId: async () => [],
      findById: async ({ triggerId: id }) =>
        triggerRow({ id, action: "SEND_EMAIL", query: COST_QUERY, active: false, ...stored }),
    },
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

  /** @scenario "A query that reads cost is refused to a member who may not see cost" */
  it("refuses to switch the stored query on for a member who may not see cost", async () => {
    const switchOn = (userId: string, on = queries) =>
      on.assertMaySwitchOn({ projectId: PROJECT, triggerId: "trigger-1", saver: { userId } });

    await expect(switchOn("user-without-cost")).rejects.toMatchObject({
      code: "trigger_query_invalid",
    });
    await expect(switchOn("user-with-cost")).resolves.toEqual({
      checked: { query: COST_QUERY },
    });
    const running = queriesWithCostFor("user-with-cost", { active: true });
    await expect(switchOn("user-without-cost", running)).resolves.toEqual({});
  });

  it("plans a copy the platform makes without asking about a person", async () => {
    await expect(planFor(null)).resolves.toMatchObject({ query: COST_QUERY });
  });
});

describe("given a stored query that reads tool calls, in a project that restricts them", () => {
  /** @scenario "A stored query that reads tool calls is switched on again in a project that restricts them" */
  it("switches it on, as its runs read them, and still refuses to save it", async () => {
    const queries = queriesOver({
      stored: { query: TOOLS_QUERY },
      describeLangWatchQLStatement: async ({ isBackgroundRun }) =>
        isBackgroundRun ? DESCRIBED : { valid: false, issues: [TOOLS_REFUSED] },
    });
    const saver = { userId: "user-1" };

    await expect(
      queries.assertMaySwitchOn({ projectId: PROJECT, triggerId: "trigger-1", saver }),
    ).resolves.toEqual({ checked: { query: TOOLS_QUERY } });
    await expect(
      queries.planFor({ projectId: PROJECT, query: TOOLS_QUERY, monitorId: null, saver }),
    ).rejects.toMatchObject({ code: "trigger_query_invalid" });
  });
});

describe("given an Add to dataset follow-up in a project that hides trace output", () => {
  const written =
    "SELECT TraceId, Passed, Score, Label, Reason FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0";
  const saver = { userId: "user-1" };
  const queries = queriesOver({
    ...realStatementDescriber({ projectView: { canSeeCapturedOutput: false } }),
    stored: { query: written, monitorId: "monitor_1" },
  });

  /** @scenario "An Add to dataset follow-up is saved and switched on while trace output is hidden" */
  it("saves, describes and switches on the statement the editor writes, unchanged", async () => {
    const follow = { projectId: PROJECT, query: written, monitorId: "monitor_1", saver };

    await expect(queries.planFor(follow)).resolves.toMatchObject({ query: written });
    await expect(queries.describe(follow)).resolves.toMatchObject({ valid: true });
    await expect(
      queries.assertMaySwitchOn({ projectId: PROJECT, triggerId: "trigger-1", saver }),
    ).resolves.toEqual({ checked: { query: written } });
  });

  /** @scenario "A query of the member's own that reads hidden output is still refused" */
  it.each([
    { name: "an automation", query: written, monitorId: null },
    {
      name: "a follow-up that filters on the reason",
      query: written.replace("Passed = 0", "Reason = 'rude'"),
      monitorId: "monitor_1",
    },
    {
      name: "a follow-up that selects columns of its own",
      query: written.replace("Passed, Score, ", ""),
      monitorId: "monitor_1",
    },
  ])("refuses $name", async ({ query, monitorId }) => {
    await expect(
      queries.planFor({ projectId: PROJECT, query, monitorId, saver }),
    ).rejects.toMatchObject({ code: "trigger_query_invalid" });
  });
});
