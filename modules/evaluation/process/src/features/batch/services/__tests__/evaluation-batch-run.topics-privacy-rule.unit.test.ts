/**
 * The topic evaluation LangWatch made, in a project whose Data privacy rules restrict what its
 * saved statement reads.
 * @see modules/evaluation/specs/online-evaluation-topic-clustering.feature
 */
import {
  type AnalyticsApi,
  LangWatchQLNotPermittedError,
  type LangWatchQLProtections,
} from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { TOPIC_CONVERSATION_STATEMENT, TOPIC_TRACE_STATEMENT } from "@langwatch/topic-contract";
import { describe, expect, it } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { MemoryEvaluationTopicsChannel } from "../../../../channels/memory/memory.evaluation-topics.channel.ts";
import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import { EvaluationBatchRunService } from "../evaluation-batch-run.service.ts";

const KEY = { projectId: "project-topics", monitorId: "monitor-topics" };
const NOW = Date.parse("2026-12-18T15:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

const OPEN: LangWatchQLProtections = {
  catalogue: { permissions: [] },
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: { tools: { canSee: true } },
};
const RULES = {
  input: { ...OPEN, canSeeCapturedInput: false },
  output: { ...OPEN, canSeeCapturedOutput: false },
  tools: { ...OPEN, contentCategories: { tools: { canSee: false } } },
} satisfies Record<string, LangWatchQLProtections>;
const UNREADABLE: LangWatchQLProtections = {
  ...OPEN,
  canSeeCapturedInput: false,
  canSeeCapturedOutput: false,
  contentCategories: { tools: { canSee: false } },
  isContentPolicyUnreadable: true,
};

/** What the policy keeps from each statement: a transcript holds input, output and tool calls. */
function missingGatesOf(sql: string, protections: LangWatchQLProtections): string[] {
  const isTranscript = sql.includes("conversation(");
  return [
    ...(protections.canSeeCapturedInput ? [] : ["input"]),
    ...(isTranscript && !protections.canSeeCapturedOutput ? ["output"] : []),
    ...(isTranscript && protections.contentCategories?.tools?.canSee === false ? ["tools"] : []),
  ];
}

function assertPermitted(sql: string, protections: LangWatchQLProtections): void {
  const missingGates = missingGatesOf(sql, protections);
  if (missingGates.length === 0) return;
  throw new LangWatchQLNotPermittedError([
    {
      code: "GATED_COLUMN",
      clause: "projection",
      message: "This column is not available to you.",
      hint: "Remove the column.",
      missingGates,
    },
  ]);
}

/** One topic evaluation run a day at a time, under the project view a test sets. */
function topicEvaluation({
  systemCreated = true,
  query = TOPIC_CONVERSATION_STATEMENT,
}: { systemCreated?: boolean; query?: string } = {}) {
  const state = { projectView: OPEN, now: NOW };
  const windows = MemoryEvaluationBatchWindowRepository.create();
  const topics = MemoryEvaluationTopicsChannel.create();
  topics.answerWith(async ({ texts }) => ({
    kind: "clustered",
    mode: "first",
    assignments: texts.map(() => "Refund requests"),
    topics: ["Refund requests"],
    costUsd: 0,
    embeddingsModel: "openai/text-embedding-3-small",
  }));
  const sent: ExecuteEvaluationCommandData[] = [];
  const read: string[] = [];
  const isConversation = query === TOPIC_CONVERSATION_STATEMENT;
  const monitor = buildMonitor({
    id: KEY.monitorId,
    projectId: KEY.projectId,
    executionMode: "ON_MESSAGE",
    enabled: true,
    level: "batch",
    query,
    matchPlan: {
      version: 2,
      mode: "scheduled",
      conditions: [],
      end: null,
      reads: [],
      dependsOn: [],
      variables: [
        isConversation
          ? {
              name: "conversation",
              appFunction: "conversation",
              text: "conversation(ConversationId)",
              source: null,
            }
          : { name: "input", appFunction: null, text: "CapturedInput", source: null },
      ],
    },
    schedule: { cron: "0 0 * * *", timezone: "UTC" },
    checkType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
    evaluator: null,
    systemCreated,
  });
  const runner = EvaluationBatchRunService.create({
    windows,
    flag: { isOnStrictly: async () => true },
    monitors: createApiFixture<MonitorApi>({ findById: async () => monitor }),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    authz: createApiFixture<AuthzApi>({
      getStanding: async () => ({ person: true, organization: true }),
    }),
    analytics: createApiFixture<AnalyticsApi>({
      resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
      resolveProjectProtections: async () => state.projectView,
      resolveSavedBackgroundQueryProtections: async () => ({
        ...state.projectView,
        contentCategories: OPEN.contentCategories,
      }),
      resolveSystemStatementProtections: async () => OPEN,
      assertLangWatchQLWithinBounds: async () => undefined,
      validateLangWatchQL: ({ sql, protections }) => {
        assertPermitted(sql, protections);
        return { parameters: [], appFunctions: [] };
      },
      executeLangWatchQLPass: async ({ sql, protections, pass }) => {
        assertPermitted(sql, protections);
        read.push(sql);
        const row = { TraceId: "trace-1", ConversationId: "conversation-1" };
        const rows = pass.kind === "count" ? [{ total: 1 }] : [row];
        return { columns: [], rows } as never;
      },
      executeLangWatchQL: async ({ sql, protections }) => {
        assertPermitted(sql, protections);
        return { columns: [], rows: [] } as never;
      },
      hydrateLangWatchQLTextPage: async ({ sql, protections }) => {
        assertPermitted(sql, protections);
        read.push(sql);
        const text = sql.includes("conversation(")
          ? { ConversationId: "conversation-1", conversation: "a transcript" }
          : { input: "an input" };
        return { rows: [{ TraceId: "trace-1", ...text }], isComplete: true };
      },
    }),
    budgets: { check: async () => ({ kind: "may_run" }) },
    costs: { recordCost: async () => "cost-1" },
    confirmedOrganization: { allowsUnattendedSpend: async () => true },
    lateTraces: { judge: async () => undefined, judgeRefused: async () => undefined },
    topics,
    models: { findModelToCall: async () => "openai/gpt-5-mini" },
    dispatch: async (data) => {
      sent.push(data);
    },
    now: () => state.now,
  });
  const run = async () => {
    read.length = 0;
    await runner.runMonitor(KEY);
  };
  const recorded = () => windows.findRecent({ ...KEY, limit: 50 });
  return { state, run, recorded, sent, read, topics };
}

describe("the topic evaluation LangWatch made", () => {
  describe("when a rule restricts its saved statement from the project", () => {
    /** @scenario "LangWatch's topic evaluation goes on under a rule that restricts its statement" */
    it.each([
      ["input", TOPIC_CONVERSATION_STATEMENT],
      ["output", TOPIC_CONVERSATION_STATEMENT],
      ["tools", TOPIC_CONVERSATION_STATEMENT],
      ["input", TOPIC_TRACE_STATEMENT],
    ] as const)("groups each trace's input under a rule on %s", async (category, query) => {
      const { state, run, recorded, sent, read, topics } = topicEvaluation({ query });
      state.projectView = RULES[category];

      await run();

      expect(new Set(read)).toEqual(new Set([TOPIC_TRACE_STATEMENT]));
      expect(topics.calls.map(({ texts }) => texts)).toEqual([["an input"]]);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.batch?.topic).toMatchObject({ kind: "topic", name: "Refund requests" });
      expect(await recorded()).toEqual([
        expect.objectContaining({ status: "judged", error: null }),
      ]);
    });

    /** @scenario "LangWatch's topic evaluation goes on under a rule that restricts its statement" */
    it("reads its saved statement before the rule is set and after it is removed", async () => {
      const { state, run, read } = topicEvaluation();

      await run();
      expect(new Set(read)).toEqual(new Set([TOPIC_CONVERSATION_STATEMENT]));

      state.now += DAY_MS;
      state.projectView = RULES.input;
      await run();
      expect(new Set(read)).toEqual(new Set([TOPIC_TRACE_STATEMENT]));

      state.now += DAY_MS;
      state.projectView = OPEN;
      await run();
      expect(new Set(read)).toEqual(new Set([TOPIC_CONVERSATION_STATEMENT]));
    });
  });

  describe("when the privacy policy cannot be read", () => {
    /** @scenario "LangWatch's topic evaluation waits while the privacy policy cannot be read" */
    it("claims no window, and runs it once the policy can be read", async () => {
      const { state, run, recorded, read, topics } = topicEvaluation();
      state.projectView = UNREADABLE;

      await run();
      expect(read).toEqual([]);
      expect(topics.calls).toEqual([]);
      expect(await recorded()).toEqual([]);

      state.projectView = OPEN;
      await run();
      expect(topics.calls).toHaveLength(1);
      expect(await recorded()).toEqual([expect.objectContaining({ status: "judged" })]);
    });
  });
});

describe("a topic evaluation a member made or repurposed", () => {
  /** @scenario "A topic evaluation a member made or changed keeps the project's own reading" */
  it("fails its window under a rule on what its statement reads", async () => {
    const { state, run, recorded, read, topics } = topicEvaluation({ systemCreated: false });
    state.projectView = RULES.input;

    await run();

    expect(read).toEqual([]);
    expect(topics.calls).toEqual([]);
    expect(await recorded()).toEqual([
      expect.objectContaining({ status: "failed", error: expect.any(String) }),
    ]);
  });
});
