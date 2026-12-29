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
import { batchItemInputsMarkerOf } from "../../../../rules/evaluation-batch-inputs.rules.ts";
import { EvaluationBatchItemInputsService } from "../evaluation-batch-item-inputs.service.ts";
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
  const state = {
    projectView: OPEN,
    now: NOW,
    afterPolicyRead: () => undefined as unknown,
    edit: {},
  };
  let policyReads = 0;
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
  const monitors = createApiFixture<MonitorApi>({
    findById: async () => ({ ...monitor, ...state.edit }),
  });
  const analytics = createApiFixture<AnalyticsApi>({
    resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
    resolveProjectProtections: async () => state.projectView,
    resolveSavedBackgroundQueryProtections: async () => {
      policyReads += 1;
      const view = { ...state.projectView, contentCategories: OPEN.contentCategories };
      state.afterPolicyRead();
      return view;
    },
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
  });
  const runner = EvaluationBatchRunService.create({
    windows,
    flag: { isOnStrictly: async () => true },
    monitors,
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    authz: createApiFixture<AuthzApi>({
      getStanding: async () => ({ person: true, organization: true }),
    }),
    analytics,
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
  const itemInputs = EvaluationBatchItemInputsService.create({
    stored: { resolveInputs: async ({ inputs }) => inputs },
    monitors,
    windows,
    analytics,
  });
  /** The latest item's stored preview, and its inputs as a job and as a person read them again. */
  const readAgain = async () => {
    const item = sent.at(-1)!;
    const marker = batchItemInputsMarkerOf({
      inputs: item.microbatch?.variables ?? {},
      previewBytes: 1024,
      source: {
        monitorId: item.evaluatorId,
        traceId: item.traceId,
        conversationId: item.threadId ?? null,
        periodStartMs: item.batch!.periodStartMs,
        periodEndMs: item.batch!.periodEndMs,
      },
    });
    const stored = { tenantId: KEY.projectId, inputs: marker };
    return {
      marker,
      job: await itemInputs.resolveInputsForBackgroundJob(stored),
      person: await itemInputs.resolveInputs(stored),
    };
  };
  const run = async () => {
    read.length = 0;
    await runner.runMonitor(KEY);
  };
  const recorded = () => windows.findRecent({ ...KEY, limit: 50 });
  return {
    state,
    run,
    recorded,
    sent,
    read,
    topics,
    readAgain,
    policyReads: () => policyReads,
  };
}

describe("the topic evaluation LangWatch made", () => {
  describe("when a rule restricts its saved statement from the project", () => {
    /** @scenario "LangWatch's topic evaluation goes on under a rule that restricts its statement" */
    it.each([
      ["input", TOPIC_CONVERSATION_STATEMENT],
      ["output", TOPIC_CONVERSATION_STATEMENT],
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

  describe("when a rule restricts tool calls alone", () => {
    /** @scenario "A rule on tool calls alone leaves the topics per conversation" */
    it("groups its conversations with the saved statement, as without the rule", async () => {
      const { state, run, recorded, read, topics } = topicEvaluation();
      state.projectView = RULES.tools;

      await run();

      expect(new Set(read)).toEqual(new Set([TOPIC_CONVERSATION_STATEMENT]));
      expect(topics.calls.map(({ texts }) => texts)).toEqual([["a transcript"]]);
      expect(await recorded()).toEqual([
        expect.objectContaining({ status: "judged", byConversation: true }),
      ]);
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

    /** @scenario "LangWatch's topic evaluation waits while the privacy policy cannot be read" */
    it("asks the policy once, so one lost after that fails no window", async () => {
      const { state, run, recorded, topics, policyReads } = topicEvaluation();
      state.afterPolicyRead = () => (state.projectView = UNREADABLE);

      await run();

      expect(policyReads()).toBe(1);
      expect(topics.calls).toHaveLength(1);
      expect(await recorded()).toEqual([expect.objectContaining({ status: "judged" })]);
    });
  });
});

describe("a topic item's inputs read again, as an automation's dataset row does", () => {
  /** @scenario "A topic item's inputs are read again with the statement its window used" */
  it("reads the trace's input under the rule and after it, never the conversation", async () => {
    const { state, run, readAgain } = topicEvaluation();
    state.projectView = RULES.output;
    await run();

    expect(await readAgain()).toMatchObject({
      job: { input: "an input" },
      person: { input: "an input" },
    });

    state.projectView = OPEN;
    expect(await readAgain()).toMatchObject({
      job: { input: "an input" },
      person: { input: "an input" },
    });
  });

  /** @scenario "A topic item's inputs are read again with the statement its window used" */
  it("still reads the trace's input after a member changed only the schedule", async () => {
    const { state, run, readAgain } = topicEvaluation();
    state.projectView = RULES.input;
    await run();
    state.edit = { systemCreated: false, schedule: { cron: "0 6 * * *", timezone: "UTC" } };

    const underTheRule = await readAgain();
    expect(underTheRule.job).toEqual(underTheRule.marker);

    state.projectView = OPEN;
    expect((await readAgain()).job).toEqual({ input: "an input" });
  });

  /** @scenario "A topic item's inputs are read again with the statement its window used" */
  it("reads the conversation for a window the saved statement read", async () => {
    const { run, readAgain } = topicEvaluation();
    await run();

    expect((await readAgain()).job).toEqual({ conversation: "a transcript" });
  });

  /** @scenario "A topic item whose inputs a rule withholds gives a dataset row no variables" */
  it("answers the stored preview while a rule withholds the input, with nothing to retry", async () => {
    const { state, run, readAgain } = topicEvaluation();
    state.projectView = RULES.input;
    await run();

    const { marker, job, person } = await readAgain();
    expect(job).toEqual(marker);
    expect(person).toEqual(marker);

    state.projectView = OPEN;
    expect((await readAgain()).job).toEqual({ input: "an input" });
  });

  /** @scenario "A dataset row from a batch result waits for its inputs instead of writing none" */
  it("still throws for a job while the policy cannot be read, so it retries", async () => {
    const { state, run, readAgain } = topicEvaluation();
    await run();
    state.projectView = UNREADABLE;

    await expect(readAgain()).rejects.toThrow(LangWatchQLNotPermittedError);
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
