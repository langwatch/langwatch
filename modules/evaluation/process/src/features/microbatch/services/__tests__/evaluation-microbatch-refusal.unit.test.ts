/** @see modules/evaluation/specs/online-evaluation-microbatch.feature */
import {
  type AnalyticsApi,
  type LangWatchQLProtections,
  LangWatchQLNotPermittedError,
} from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type {
  EvaluationMonitorQueryRefusedEventData,
  ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import { MONITOR_MOVED_CONVERSATION_QUERY, type MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { MemoryEvaluationMicrobatchQueueRepository } from "../../../../repositories/memory/memory.evaluation-microbatch-queue.repository.ts";
import {
  MICROBATCH_MAX_TICKS,
  MICROBATCH_PASS_SIZE,
  MICROBATCH_TICK_MS,
  microbatchSlotOf,
  queuedTraceOf,
} from "../../../../rules/evaluation-microbatch.rules.ts";
import { EvaluationMicrobatchRunService } from "../evaluation-microbatch-run.service.ts";

const loggerWarn = vi.hoisted(() => vi.fn());

vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: loggerWarn, error: vi.fn() }),
}));

beforeEach(() => loggerWarn.mockClear());

const KEY = { projectId: "project-refused", monitorId: "monitor-refused" };
const SAVED_AT = new Date("2026-12-24T09:00:00.000Z");
const FIRST_TICK = new Date("2026-12-24T09:15:00.000Z").getTime();

const VISIBLE: LangWatchQLProtections = {
  catalogue: { permissions: [] },
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};
const HIDDEN: LangWatchQLProtections = { ...VISIBLE, canSeeCapturedOutput: false };
const UNREADABLE: LangWatchQLProtections = {
  ...HIDDEN,
  canSeeCapturedInput: false,
  isContentPolicyUnreadable: true,
};

function monitorReading(overrides: Record<string, unknown> = {}) {
  return buildMonitor({
    id: KEY.monitorId,
    projectId: KEY.projectId,
    enabled: true,
    executionMode: "ON_MESSAGE",
    level: "trace",
    updatedAt: SAVED_AT,
    query: "SELECT TraceId, CapturedOutput AS answer FROM traces",
    matchPlan: {
      version: 2,
      mode: "microbatch",
      conditions: [
        {
          text: "positionCaseInsensitive(CapturedOutput, 'refund') > 0",
          kind: "custom",
          reads: [],
          runsOn: "trace_microbatch",
          dependsOn: null,
          filter: null,
        },
      ],
      end: null,
      reads: [],
      dependsOn: [],
      variables: [{ name: "answer", appFunction: null, text: "CapturedOutput", source: null }],
    },
    ...overrides,
  });
}

/** What validation throws: hidden output names its gate, a query's own shape names none. */
function refusalOf(missingGates?: readonly string[]) {
  return new LangWatchQLNotPermittedError([
    {
      code: missingGates ? "GATED_COLUMN" : "WILDCARD_NOT_ALLOWED",
      message: "not permitted",
      clause: "filter",
      hint: "Select another column.",
      ...(missingGates ? { missingGates } : {}),
    },
  ]);
}

type Conversation = ExecuteEvaluationCommandData["conversation"];

/** One monitor whose query reads output, run tick by tick under the protections a test sets. */
async function refusedProject({
  monitor = monitorReading(),
  others = [],
  traces = 1,
  conversation,
}: {
  monitor?: ReturnType<typeof monitorReading>;
  /** More online evaluations of the project, each with nothing queued. */
  others?: ReturnType<typeof monitorReading>[];
  traces?: number;
  conversation?: Conversation;
} = {}) {
  const queue = MemoryEvaluationMicrobatchQueueRepository.create();
  const reported: Omit<EvaluationMonitorQueryRefusedEventData, "tenantId">[] = [];
  const judged: string[] = [];
  const state = {
    monitor,
    protections: HIDDEN,
    refusesShape: false,
    /** Stands for a rule on the attribute the conversation id is copied from. */
    hidesConversationId: false,
    now: FIRST_TICK,
    isRecordable: true,
  };

  const enqueue = async (traceId: string, monitorId = KEY.monitorId, stage = conversation) => {
    const data: ExecuteEvaluationCommandData = {
      tenantId: KEY.projectId,
      traceId,
      evaluationId: `evaluation-${traceId}`,
      evaluatorId: monitorId,
      evaluatorType: "langevals/llm_boolean",
      occurredAt: 0,
      ...(stage ? { threadId: "conversation-1", conversation: stage } : {}),
    };
    await queue.enqueue({
      projectId: KEY.projectId,
      monitorId,
      slot: microbatchSlotOf(data),
      entry: queuedTraceOf(data),
      now: state.now,
      maxQueued: 10_000,
    });
  };
  for (let index = 1; index <= traces; index++) await enqueue(`trace-${index}`);

  const runner = EvaluationMicrobatchRunService.create({
    queue,
    flag: { isOnStrictly: async () => true },
    monitors: createApiFixture<MonitorApi>({
      findById: async ({ id }) => [state.monitor, ...others].find((one) => one.id === id),
    }),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    authz: createApiFixture<AuthzApi>({
      getStanding: async () => ({ person: true, organization: true }),
    }),
    analytics: createApiFixture<AnalyticsApi>({
      resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
      resolveSavedBackgroundQueryProtections: async () => state.protections,
      resolveSystemStatementProtections: async () => VISIBLE,
      assertLangWatchQLWithinBounds: async () => undefined,
      validateLangWatchQL: ({ sql, protections }) => {
        if (state.refusesShape) throw refusalOf();
        const isSystem = protections === VISIBLE;
        if (state.hidesConversationId && !isSystem && sql.includes("ConversationId")) {
          throw refusalOf(["attributes"]);
        }
        if (sql.includes("CapturedOutput") && !protections.canSeeCapturedOutput) {
          throw refusalOf(["output"]);
        }
        return { parameters: [], appFunctions: [] };
      },
      hydrateLangWatchQLTextPage: async ({ traceIds }) => ({
        rows: traceIds.map((TraceId) => ({ TraceId, answer: "refund" })),
        isComplete: true,
      }),
    }),
    traces: createApiFixture<TraceApi>({ findExistingTraceIds: async () => [] }),
    lifecycle: {
      monitorQueryRefused: async (fact) => {
        if (!state.isRecordable) throw new Error("The event log is away");
        reported.push(fact);
      },
    },
    dispatch: async (data) => {
      judged.push(data.traceId);
    },
    now: () => state.now,
  });
  const tick = async ({ lateMs = 0 }: { lateMs?: number } = {}) => {
    const tickAt = state.now;
    state.now += lateMs;
    await runner.runProject({ projectId: KEY.projectId, tickAt });
    state.now = tickAt + MICROBATCH_TICK_MS;
  };
  const queued = async () =>
    (await queue.takeDue({ ...KEY, now: state.now, limit: 10_000 })).map(({ slot, entry }) => ({
      slot,
      ticks: entry?.ticks,
    }));
  return { queue, state, tick, enqueue, reported, judged, queued };
}

describe("a micro-batch whose query the privacy settings refuse", () => {
  describe("when two ticks in a row refuse it", () => {
    /** @scenario "A query that reads hidden content is reported on the second tick in a row that refuses it" */
    it("reports it on the second tick, with what is hidden and since when", async () => {
      const { tick, reported } = await refusedProject();

      await tick();
      expect(reported).toEqual([]);

      await tick();
      expect(reported).toEqual([
        {
          ...KEY,
          occurredAt: FIRST_TICK + MICROBATCH_TICK_MS,
          monitorRevision: SAVED_AT.getTime(),
          gates: ["output"],
          stoppedAt: FIRST_TICK - MICROBATCH_TICK_MS,
        },
      ]);
    });
  });

  describe("when one run reads it in more than one pass", () => {
    /** @scenario "The passes of one run that refuse a query count as one tick" */
    it("reports nothing on that run", async () => {
      const { tick, reported } = await refusedProject({ traces: MICROBATCH_PASS_SIZE + 5 });

      await tick();

      expect(reported).toEqual([]);
    });
  });

  describe("when the first refused tick starts late", () => {
    /** @scenario "A refused tick that starts late is still a tick of its own" */
    it("reports it on the next tick, dated from the ticks and not from the runs", async () => {
      const { tick, reported } = await refusedProject();

      await tick({ lateMs: 50_000 });
      await tick();

      expect(reported).toEqual([
        expect.objectContaining({ stoppedAt: FIRST_TICK - MICROBATCH_TICK_MS }),
      ]);
    });
  });

  describe("when the second refusal cannot be recorded", () => {
    /** @scenario "A refusal that cannot be recorded is reported by a later tick" */
    it("keeps the trace due with no more ticks counted, and reports it later", async () => {
      const { state, tick, reported, queued } = await refusedProject();
      await tick();
      state.isRecordable = false;

      for (let index = 0; index <= MICROBATCH_MAX_TICKS; index++) await tick();
      expect(await queued()).toEqual([{ slot: "trace-1", ticks: 1 }]);

      state.isRecordable = true;
      await tick();
      expect(reported).toHaveLength(1);
    });
  });

  describe("when a tick between two refused ones accepts it", () => {
    /** @scenario "One refused tick between two accepted ones reports nothing" */
    it("starts the count over", async () => {
      const { state, tick, enqueue, reported, judged } = await refusedProject();
      await tick();
      state.protections = VISIBLE;
      await tick();
      expect(judged).toEqual(["trace-1"]);

      state.protections = HIDDEN;
      await enqueue("trace-2");
      await tick();

      expect(reported).toEqual([]);
    });
  });

  describe("when an accepted tick cannot clear the refusal", () => {
    /** @scenario "An accepted tick whose earlier refusal cannot be cleared is read again" */
    it("judges nothing and counts no tick, then judges on the next", async () => {
      const { queue, state, tick, judged, queued } = await refusedProject();
      await tick();
      state.protections = VISIBLE;
      vi.spyOn(queue, "clearRefusal").mockRejectedValueOnce(new Error("Redis is away"));

      await tick();
      expect(judged).toEqual([]);
      expect(await queued()).toEqual([{ slot: "trace-1", ticks: 1 }]);

      await tick();
      expect(judged).toEqual(["trace-1"]);
    });
  });

  describe("when the online evaluation is saved between two refused ticks", () => {
    /** @scenario "An online evaluation saved after its refused tick starts the count over" */
    it("reports nothing on the tick after the save", async () => {
      const { state, tick, reported } = await refusedProject();
      await tick();
      state.monitor = monitorReading({ updatedAt: new Date(state.now - 1) });

      await tick();

      expect(reported).toEqual([]);
    });
  });
});

describe("a micro-batch whose privacy policy cannot be read", () => {
  /** @scenario "An unreadable privacy policy reports nothing and counts no tick" */
  it("keeps the trace due with no tick counted, and judges it once the policy is read", async () => {
    const { state, tick, reported, judged, queued } = await refusedProject();
    state.protections = UNREADABLE;

    for (let index = 0; index <= MICROBATCH_MAX_TICKS; index++) await tick();
    expect(reported).toEqual([]);
    expect(await queued()).toEqual([{ slot: "trace-1", ticks: 0 }]);

    state.protections = VISIBLE;
    await tick();
    expect(judged).toEqual(["trace-1"]);
  });

  /** @scenario "An unreadable privacy policy stops only the online evaluations that read hidden content" */
  it("judges another online evaluation that reads no hidden content on the same tick", async () => {
    const other = monitorReading({ id: "monitor-visible", query: "SELECT TraceId FROM traces" });
    const { state, tick, enqueue, judged, queued } = await refusedProject({ others: [other] });
    await enqueue("trace-2", other.id);
    state.protections = UNREADABLE;

    await tick();

    expect(judged).toEqual(["trace-2"]);
    expect(await queued()).toEqual([{ slot: "trace-1", ticks: 0 }]);
  });
});

describe("a micro-batch whose query is refused for its own shape", () => {
  /** @scenario "A query refused for its own shape is not reported as hidden content" */
  it("reports nothing", async () => {
    const { state, tick, reported } = await refusedProject();
    state.refusesShape = true;

    await tick();
    await tick();

    expect(reported).toEqual([]);
    expect(loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ ...KEY, code: "lwql_not_permitted" }),
      "An online evaluation's micro-batch pass failed; its traces count one tick",
    );
  });
});

describe("a conversation's end check that reads hidden output", () => {
  const conversationMonitor = ({ quietMinutes }: { quietMinutes: number | null }) =>
    monitorReading({
      level: "thread",
      query: "SELECT TraceId, ConversationId FROM conversations",
      matchPlan: {
        version: 2,
        mode: "conversation_end",
        conditions: [],
        end: null,
        reads: [],
        dependsOn: [],
        variables: [],
      },
      endRule: {
        onEndedAttribute: false,
        quietMinutes,
        alsoEndsWhen: "positionCaseInsensitive(CapturedOutput, 'goodbye') > 0",
      },
    });

  /** @scenario "A refused end check does not stop conversations that end by quiet minutes" */
  it("reports nothing while conversations also end by quiet minutes, and judges those", async () => {
    const { tick, enqueue, reported, judged } = await refusedProject({
      conversation: { stage: "arrival" },
      monitor: conversationMonitor({ quietMinutes: 30 }),
    });

    await tick();
    await enqueue("trace-2", KEY.monitorId, { stage: "ended" });
    await tick();

    expect(reported).toEqual([]);
    expect(judged).toEqual(["trace-2"]);
  });

  /** @scenario "A conversation's end check that reads hidden content is reported too" */
  it("reports the online evaluation on the second tick", async () => {
    const { tick, reported } = await refusedProject({
      conversation: { stage: "arrival" },
      monitor: conversationMonitor({ quietMinutes: null }),
    });

    await tick();
    expect(reported).toEqual([]);
    await tick();

    expect(reported.map(({ gates }) => gates)).toEqual([["output"]]);
    expect(loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ ...KEY, code: "lwql_not_permitted" }),
      "A conversation micro-batch pass failed; its entries count one tick",
    );
  });
});

describe("a conversation-level evaluation under a rule that restricts the conversation id", () => {
  const conversationsReading = (query: string) =>
    monitorReading({
      level: "thread",
      query,
      matchPlan: {
        version: 2,
        mode: "conversation_end",
        conditions: [],
        end: null,
        reads: [],
        dependsOn: [],
        variables: [],
      },
      endRule: { onEndedAttribute: false, quietMinutes: 30, alsoEndsWhen: null },
    });

  /** @scenario "The conversation statement the upgrade wrote keeps running under a privacy rule" */
  it("judges an ended conversation on the statement the upgrade wrote", async () => {
    const { state, tick, reported, judged } = await refusedProject({
      conversation: { stage: "ended" },
      monitor: conversationsReading(MONITOR_MOVED_CONVERSATION_QUERY),
    });
    state.hidesConversationId = true;

    await tick();
    await tick();

    expect(judged).toEqual(["trace-1"]);
    expect(reported).toEqual([]);
  });

  /** @scenario "The conversation statement the upgrade wrote keeps running under a privacy rule" */
  it("reports any other statement that names the conversation id", async () => {
    const { state, tick, reported, judged } = await refusedProject({
      conversation: { stage: "ended" },
      monitor: conversationsReading(`${MONITOR_MOVED_CONVERSATION_QUERY} WHERE 1 = 1`),
    });
    state.hidesConversationId = true;

    await tick();
    await tick();

    expect(judged).toEqual([]);
    expect(reported.map(({ gates }) => gates)).toEqual([["attributes"]]);
  });
});
