/**
 * @vitest-environment node
 * Saving an online evaluation whose query LangWatch wrote, in a project whose privacy rules
 * restrict what that query reads: the real policy judges the statements that read input.
 * @see modules/monitor/specs/monitor-query.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { realStatementDescriber } from "@langwatch/analytics-process/testing";
import {
  MONITOR_MOVED_CONVERSATION_QUERY,
  MonitorQueryInvalidError,
  type MonitorCreateInput,
  type MonitorUpdateInput,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeMonitorEvaluators,
  FakeRecoverySwitch,
} from "./monitor.fixture.ts";

const PROJECT = "project-1";
const TOPICS_QUERY = [
  "SELECT TraceId,",
  "  CapturedInput AS input",
  "FROM traces",
  "WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)}",
  "  AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}",
].join("\n");
const NIGHTLY = { cron: "0 3 * * *", timezone: "UTC" };
const QUIET = { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 30 };

const TOPICS: MonitorCreateInput = {
  projectId: PROJECT,
  name: "Topics",
  checkType: "langevals/llm_category",
  evaluatorId: "evaluator-1",
  preconditions: [],
  parameters: {},
  sample: 1,
  executionMode: "ON_MESSAGE",
  level: "batch",
  query: TOPICS_QUERY,
  schedule: NIGHTLY,
};
const CONVERSATIONS: MonitorCreateInput = {
  ...TOPICS,
  name: "Tone",
  level: "conversation",
  query: MONITOR_MOVED_CONVERSATION_QUERY,
  schedule: null,
  endRule: QUIET,
};

/** A project whose rules restrict input and, as an attribute rule does, the conversation id. */
function restrictedProject() {
  const real = realStatementDescriber({ projectView: { canSeeCapturedInput: false } });
  const recoverySwitch = new FakeRecoverySwitch();
  recoverySwitch.onlineEvaluationsEditor = true;
  const rules = { active: true };
  const open = realStatementDescriber();
  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(MemoryMonitorRepository.create()),
    evaluators: new FakeMonitorEvaluators(["evaluator-1"]),
    recoverySwitch,
    analytics: createApiFixture<AnalyticsApi>({
      describeLangWatchQLStatement: async (input) => {
        if (!rules.active) return open.describeLangWatchQLStatement(input);
        const namesId = input.sql.includes("ConversationId");
        if (!namesId || input.isSystemStatement) return real.describeLangWatchQLStatement(input);
        const message = 'The field "ConversationId" is not available to you.';
        return {
          valid: false,
          issues: [{ code: "GATED_COLUMN", message, missingGates: ["attributes"] }],
        };
      },
    }),
  });
  /** Saves it while no rule is set, as every evaluation from before the rule was. */
  const savedBefore = async (input: MonitorCreateInput) => {
    rules.active = false;
    const monitor = await app.create(input);
    rules.active = true;
    return monitor;
  };
  return { app, savedBefore };
}

/** A full save of the evaluation as the editor sends it. */
function fullSave(id: string, input: MonitorCreateInput): MonitorUpdateInput {
  const { id: _id, systemCreated: _system, batchStartsAt: _starts, ...rest } = input;
  return { ...rest, id, mappings: null };
}

describe("given a project whose privacy rules restrict what LangWatch's own query reads", () => {
  describe("when LangWatch creates its topic evaluation", () => {
    /** @scenario "A query LangWatch wrote is saved again under a privacy rule that restricts it" */
    it("saves it, and saves a rename and a full save that leave its query", async () => {
      const { app } = restrictedProject();

      const { id } = await app.create({ ...TOPICS, systemCreated: true });
      await app.patch({ id, projectId: PROJECT, changes: { name: "Subjects" } });
      const saved = await app.update(fullSave(id, { ...TOPICS, name: "Our topics" }));

      expect(saved).toMatchObject({ name: "Our topics", query: TOPICS_QUERY, systemCreated: true });
    });
  });

  describe("when a member saves a conversation evaluation the upgrade moved", () => {
    /** @scenario "A query LangWatch wrote is saved again under a privacy rule that restricts it" */
    it("saves it while its query stays as it is", async () => {
      const { app, savedBefore } = restrictedProject();
      const { id } = await savedBefore(CONVERSATIONS);

      const saved = await app.update(fullSave(id, { ...CONVERSATIONS, name: "Politeness" }));

      expect(saved).toMatchObject({ name: "Politeness", query: MONITOR_MOVED_CONVERSATION_QUERY });
    });

    /** @scenario "The same query written by a member is judged by the project's own rules" */
    it("refuses an end condition that reads restricted input", async () => {
      const { app, savedBefore } = restrictedProject();
      const { id } = await savedBefore(CONVERSATIONS);
      const endRule = { ...QUIET, alsoEndsWhen: "position(CapturedInput, 'bye') > 0" };

      await expect(app.update(fullSave(id, { ...CONVERSATIONS, endRule }))).rejects.toThrow(
        MonitorQueryInvalidError,
      );
    });
  });

  describe("when a member writes exactly that query", () => {
    /** @scenario "The same query written by a member is judged by the project's own rules" */
    it.each([
      ["the topic evaluation's", TOPICS],
      ["the moved conversation evaluation's", CONVERSATIONS],
    ])("refuses %s in a new online evaluation and in a draft", async (_whose, input) => {
      const { app } = restrictedProject();

      await expect(app.create(input)).rejects.toThrow(MonitorQueryInvalidError);
      const draft = await app.describeQuery({
        projectId: PROJECT,
        level: input.level ?? "trace",
        query: input.query ?? "",
        endRule: input.endRule ?? null,
        schedule: input.schedule ?? null,
      });
      expect(draft).toMatchObject({ valid: false });
    });

    /** @scenario "The same query written by a member is judged by the project's own rules" */
    it("refuses the topic evaluation once a member makes it another workload", async () => {
      const { app } = restrictedProject();
      const { id } = await app.create({ ...TOPICS, systemCreated: true });
      const schedule = { cron: "0 5 * * *", timezone: "UTC" };

      await expect(app.update(fullSave(id, { ...TOPICS, schedule }))).rejects.toThrow(
        MonitorQueryInvalidError,
      );
    });
  });
});
