/**
 * @vitest-environment node
 * Copying a monitor judges its query as a save in the target project does.
 * @see modules/monitor/specs/monitor-query.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeMonitorEvaluators,
  FakeRecoverySwitch,
} from "./monitor.fixture.ts";

const NOW = new Date("2026-12-22T00:00:00.000Z");
const SOURCE = "project-source";
const TOOLS_VISIBLE = "project-tools-visible";
const TOOLS_HIDDEN = "project-tools-hidden";
const READS_TOOL_CALLS = "SELECT TraceId, llm_messages(TraceId) AS messages FROM traces";

const plain: MonitorWithEvaluator = {
  id: "monitor-1",
  projectId: SOURCE,
  experimentId: null,
  evaluatorId: "evaluator-1",
  checkType: "langevals/llm_boolean",
  name: "Tool use",
  slug: "tool-use-tor-1",
  executionMode: "ON_MESSAGE",
  enabled: true,
  preconditions: [],
  parameters: {},
  mappings: { mapping: {}, expansions: [] },
  sample: 1,
  level: "trace",
  threadIdleTimeout: null,
  createdAt: NOW,
  updatedAt: NOW,
  evaluator: null,
};
const readingTools: MonitorWithEvaluator = { ...plain, query: READS_TOOL_CALLS, matchPlan: null };

/** Analytics as each project's own view answers it: one of them hides tool calls. */
const analytics = createApiFixture<AnalyticsApi>({
  describeLangWatchQLStatement: async ({ projectId }) =>
    projectId === TOOLS_HIDDEN
      ? {
          valid: false,
          issues: [{ code: "APP_FUNCTION_GATED", message: "llm_messages is not available." }],
        }
      : {
          valid: true,
          view: "traces",
          conditions: [],
          selections: [
            { text: "TraceId", alias: null, appFunction: null },
            {
              text: "llm_messages(TraceId) AS messages",
              alias: "messages",
              appFunction: "llm_messages",
            },
          ],
          parameters: [],
          hasLimit: false,
        },
});

function harness({ source, flag = true }: { source: MonitorWithEvaluator; flag?: boolean }) {
  const repository = MemoryMonitorRepository.create({ seed: [source] });
  const evaluators = new FakeMonitorEvaluators(["evaluator-1", "evaluator_copy"]);
  const recoverySwitch = new FakeRecoverySwitch();
  recoverySwitch.onlineEvaluationsEditor = flag;
  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(repository),
    evaluators,
    recoverySwitch,
    analytics,
  });
  const copyInto = (targetProjectId: string) =>
    app.copy({
      monitorId: source.id,
      sourceProjectId: SOURCE,
      targetProjectId,
      actor: { id: "user-1" },
    });

  return { copyInto, evaluators, repository };
}

describe("given a monitor whose query reads tool calls", () => {
  describe("when it is copied into a project whose saves may not read them", () => {
    /** @scenario "Copying a monitor whose query the target project would not save is refused" */
    it.each([
      ["with the query fields", true],
      ["without the query fields yet", false],
    ])("refuses the copy into a project %s and writes no monitor", async (_project, flag) => {
      const { copyInto, evaluators, repository } = harness({ source: readingTools, flag });

      await expect(copyInto(TOOLS_HIDDEN)).rejects.toMatchObject({
        code: "validation_error",
        meta: { issues: [{ field: "query", code: "APP_FUNCTION_GATED" }] },
      });

      await expect(repository.findAll({ projectId: TOOLS_HIDDEN })).resolves.toEqual([]);
      expect(evaluators.archived).toEqual([{ id: "evaluator_copy", projectId: TOOLS_HIDDEN }]);
    });
  });

  describe("when it is copied into a project whose saves may read them", () => {
    /** @scenario "A copied query is stored with the match plan the target project derives" */
    it("keeps the query and stores the plan derived for the target", async () => {
      const { copyInto, repository } = harness({ source: readingTools });

      await copyInto(TOOLS_VISIBLE);

      const [stored] = await repository.findAll({ projectId: TOOLS_VISIBLE });
      expect(stored).toMatchObject({
        query: READS_TOOL_CALLS,
        matchPlan: { mode: "microbatch" },
        enabled: false,
      });
    });
  });
});

describe("given a monitor whose end condition reads tool calls", () => {
  describe("when it is copied into a project whose saves may not read them", () => {
    /** @scenario "Copying a monitor whose query the target project would not save is refused" */
    it("refuses the copy naming the end rule and writes no monitor", async () => {
      const { copyInto, repository } = harness({
        source: {
          ...plain,
          level: "thread",
          endRule: {
            onEndedAttribute: false,
            alsoEndsWhen: "llm_messages(TraceId) != ''",
            quietMinutes: null,
          },
        },
      });

      await expect(copyInto(TOOLS_HIDDEN)).rejects.toMatchObject({
        meta: { issues: [{ field: "endRule", code: "APP_FUNCTION_GATED" }] },
      });

      await expect(repository.findAll({ projectId: TOOLS_HIDDEN })).resolves.toEqual([]);
    });
  });
});

describe("given a monitor without a query", () => {
  describe("when it is copied into a project whose saves may not read tool calls", () => {
    /** @scenario "A monitor without a query is copied without judging one" */
    it("writes the copy", async () => {
      const { copyInto, repository } = harness({ source: plain });

      const replica = await copyInto(TOOLS_HIDDEN);

      const stored = await repository.findAll({ projectId: TOOLS_HIDDEN });
      expect(stored.map((monitor) => monitor.id)).toEqual([replica.id]);
    });
  });
});
