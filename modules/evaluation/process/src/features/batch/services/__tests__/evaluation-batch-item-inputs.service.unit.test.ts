/** @see modules/evaluation/specs/online-evaluation-batch-level.feature */
import {
  type AnalyticsApi,
  LangWatchQLRateLimitedError,
  type LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";
import {
  EVAL_INPUTS_HARD_CEILING_BYTES,
  EVAL_INPUTS_INLINE_MAX_BYTES,
  evaluationReportedEventDataSchema,
  type ExecuteEvaluationCommandData,
  OFFLOADED_INPUTS_MARKER_KEY,
  readStoredEvaluationInputs,
} from "@langwatch/evaluation-contract";
import type { MonitorApi, MonitorMatchPlan } from "@langwatch/monitor-contract";
import { memoryObjectStorage } from "@langwatch/process-stores";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it } from "vitest";

import { ErasedTraces } from "../../../../__tests__/support/erased-traces.fixture.ts";
import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import {
  refuseHiddenTools,
  TOOLS_RESTRICTED_PROJECT,
} from "../../../../__tests__/support/tools-restricted-project.fixture.ts";
import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import { ObjectStorageEvaluationInputRepository } from "../../../../repositories/object-storage/object-storage.evaluation-input.repository.ts";
import { offloadedInputKeysOf } from "../../../../rules/evaluation-input-object.rules.ts";
import { EvaluationErasedTraceService } from "../../../../services/evaluation-erased-trace.service.ts";
import { EvaluationReportedEventService } from "../../../../services/evaluation-reported-event.service.ts";
import {
  EVAL_INPUTS_PREVIEW_BYTES,
  type EvaluationInputsOffload,
  EvaluationInputsOffloadService,
} from "../../../execution/services/evaluation-inputs-offload.service.ts";
import { EvaluationBatchItemInputsService } from "../evaluation-batch-item-inputs.service.ts";

const PROJECT = "project-batch";
const MONITOR = "monitor-batch";
const PERIOD_START = Date.parse("2026-12-17T00:00:00.000Z");
const PERIOD_END = Date.parse("2026-12-18T00:00:00.000Z");
const TRACE_QUERY =
  "SELECT TraceId, ComputedInput AS question FROM traces " +
  "WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)} " +
  "AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}";
const CONVERSATION_QUERY =
  "SELECT TraceId, ConversationId, Transcript AS question FROM conversations " +
  "WHERE LastTraceAt >= {dashboard_context_period_start:DateTime64(3)} " +
  "AND LastTraceAt < {dashboard_context_period_end:DateTime64(3)}";
const PLAN: MonitorMatchPlan = {
  version: 2,
  mode: "scheduled",
  conditions: [],
  end: null,
  reads: [],
  dependsOn: [],
  variables: [{ name: "question", appFunction: null, text: "ComputedInput", source: null }],
};

type Marker = Record<string, unknown> & {
  [OFFLOADED_INPUTS_MARKER_KEY]: Record<string, unknown>;
};

function command(
  overrides: Partial<ExecuteEvaluationCommandData> = {},
): ExecuteEvaluationCommandData {
  return {
    tenantId: PROJECT,
    traceId: "trace-1",
    evaluationId: "eval-1",
    evaluatorId: MONITOR,
    evaluatorType: "langevals/llm_boolean",
    occurredAt: PERIOD_END + 60_000,
    ...overrides,
  };
}

const batchCommand = (overrides: Partial<ExecuteEvaluationCommandData> = {}) =>
  command({
    threadId: "conversation-1",
    batch: { periodStartMs: PERIOD_START, periodEndMs: PERIOD_END },
    ...overrides,
  });

/** An offload that fails the test when called: a batch item never reaches it. */
const refusingOffload = {
  offload: async (): Promise<Record<string, unknown>> => {
    throw new Error("a batch item's inputs must never be offloaded");
  },
};

function reporter(offload: EvaluationInputsOffload) {
  return EvaluationReportedEventService.create({
    inputsOffload: offload,
    erasedTraces: EvaluationErasedTraceService.create({ traces: new ErasedTraces().api }),
  });
}

async function storedInputsOf(
  data: ExecuteEvaluationCommandData,
  inputs: Record<string, unknown>,
  offload: EvaluationInputsOffload = refusingOffload,
): Promise<Record<string, unknown>> {
  const [event] = await reporter(offload).emit(data, { status: "processed", inputs });
  return evaluationReportedEventDataSchema.parse(event!.data).inputs ?? {};
}

describe("a batch item's reported result", () => {
  describe("given inputs of a few bytes", () => {
    /** @scenario "A batch item's run stores only a preview of its inputs and the item they came from" */
    it("stores the stored-object marker with the whole text as its preview and the item it names", async () => {
      const stored = (await storedInputsOf(batchCommand(), { question: "refund?" })) as Marker;

      expect(stored).toEqual({
        [OFFLOADED_INPUTS_MARKER_KEY]: {
          id: "",
          sizeBytes: 22,
          sha256: null,
          preview: '{"question":"refund?"}',
          truncatedPreview: false,
          batchItem: {
            monitorId: MONITOR,
            traceId: "trace-1",
            conversationId: "conversation-1",
            periodStartMs: PERIOD_START,
            periodEndMs: PERIOD_END,
          },
        },
      });
    });
  });

  describe("given inputs past the inline and the object ceilings", () => {
    /** @scenario "A batch item's run stores only a preview of its inputs and the item they came from" */
    it("keeps at most 16 KiB of preview and uploads nothing", async () => {
      for (const bytes of [2 * 1024 * 1024, EVAL_INPUTS_HARD_CEILING_BYTES + 1]) {
        const stored = (await storedInputsOf(batchCommand({ threadId: undefined }), {
          question: "x".repeat(bytes),
        })) as Marker;
        const marker = stored[OFFLOADED_INPUTS_MARKER_KEY];

        expect(Buffer.byteLength(marker.preview as string, "utf8")).toBeLessThanOrEqual(
          EVAL_INPUTS_PREVIEW_BYTES,
        );
        expect(marker.truncatedPreview).toBe(true);
        expect(marker.id).toBe("");
        expect(marker.sha256).toBeNull();
        expect(marker).not.toHaveProperty("key");
        expect(marker.batchItem).toMatchObject({ conversationId: null });
        expect(Buffer.byteLength(JSON.stringify(stored), "utf8")).toBeLessThan(17 * 1024);
      }
    });

    /** @scenario "A batch item's run stores only a preview of its inputs and the item they came from" */
    it("cuts the preview before a character it would split, so it stays a prefix within 16 KiB", async () => {
      const inputs = { question: "a".repeat(16_370) + "😀" + "z".repeat(30) };
      const stored = (await storedInputsOf(batchCommand(), inputs)) as Marker;
      const preview = stored[OFFLOADED_INPUTS_MARKER_KEY].preview as string;

      expect(Buffer.byteLength(preview, "utf8")).toBeLessThanOrEqual(EVAL_INPUTS_PREVIEW_BYTES);
      expect(JSON.stringify(inputs).startsWith(preview)).toBe(true);
      expect(preview).not.toContain("�");
    });

    /** @scenario "A batch item's run stores only a preview of its inputs and the item they came from" */
    it("stores only the preview when the operator switched offloading off", async () => {
      const keepsInline = {
        offload: async ({ inputs }: { inputs: Record<string, unknown> }) => inputs,
      };
      const stored = (await storedInputsOf(
        batchCommand(),
        { question: "x".repeat(64 * 1024) },
        keepsInline,
      )) as Marker;

      expect(stored[OFFLOADED_INPUTS_MARKER_KEY].truncatedPreview).toBe(true);
      expect(stored).not.toHaveProperty("question");
    });
  });

  describe("given a trace-level run", () => {
    /** @scenario "A run at trace or conversation level keeps its inputs as before" */
    it("stores the inputs inline, as the judge saw them", async () => {
      const keepsInline = {
        offload: async ({ inputs }: { inputs: Record<string, unknown> }) => inputs,
      };

      expect(await storedInputsOf(command(), { question: "refund?" }, keepsInline)).toEqual({
        question: "refund?",
      });
    });
  });
});

describe("reading a batch item's inputs again", () => {
  let monitor: ReturnType<typeof buildMonitor> | null;
  let pages: {
    traceIds: readonly string[];
    conversationIds?: readonly string[];
    timeWindow?: LangWatchQLTimeWindow;
  }[];
  let rateLimited: boolean;
  let admissions: number;
  let hydrateFails: boolean;
  /** Whether the evaluation's statement reads tool calls, which the project restricts. */
  let readsTools: boolean;

  beforeEach(() => {
    monitor = monitorOf(TRACE_QUERY);
    pages = [];
    rateLimited = false;
    admissions = 0;
    hydrateFails = false;
    readsTools = false;
  });

  function monitorOf(query: string) {
    return buildMonitor({
      id: MONITOR,
      projectId: PROJECT,
      executionMode: "ON_MESSAGE",
      enabled: true,
      level: "batch",
      query,
      matchPlan: PLAN,
      schedule: { cron: "0 0 * * *", timezone: "UTC" },
    });
  }

  function service() {
    const analytics = createApiFixture<AnalyticsApi>({
      resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "batch-key" }),
      ...TOOLS_RESTRICTED_PROJECT,
      assertLangWatchQLWithinBounds: async () => {
        admissions += 1;
        if (rateLimited) throw new LangWatchQLRateLimitedError({ retryAfterSeconds: 30 });
      },
      validateLangWatchQL: ({ protections }) => {
        if (readsTools) refuseHiddenTools(protections);
        return { parameters: [], appFunctions: [] };
      },
      hydrateLangWatchQLTextPage: async ({ traceIds, conversationIds, timeWindow }) => {
        if (hydrateFails) throw new Error("ClickHouse is down");
        pages.push({ traceIds, conversationIds, timeWindow });
        return {
          rows: traceIds.map((TraceId) => ({
            TraceId,
            question: `the full question of ${TraceId}`,
          })),
          isComplete: true,
        };
      },
      executeLangWatchQL: async () => {
        throw new Error("a stored item names its conversation, so none is looked up");
      },
    });
    const monitors = createApiFixture<MonitorApi>({ findById: async () => monitor as never });
    const stored = makeOffload();
    const windows = MemoryEvaluationBatchWindowRepository.create();
    return EvaluationBatchItemInputsService.create({ stored, monitors, windows, analytics });
  }

  async function batchMarker(overrides: Partial<ExecuteEvaluationCommandData> = {}) {
    return storedInputsOf(batchCommand(overrides), { question: "the full q" });
  }

  /** @scenario "A batch item's full inputs are read again from its trace or conversation" */
  it("reads the evaluation's statement again for the item's trace inside its window", async () => {
    const inputs = await service().resolveInputs({
      tenantId: PROJECT,
      inputs: await batchMarker(),
    });

    expect(inputs).toEqual({ question: "the full question of trace-1" });
    expect(pages).toEqual([
      {
        traceIds: ["trace-1"],
        conversationIds: undefined,
        timeWindow: { start: "2026-12-17T00:00:00.000Z", end: "2026-12-18T00:00:00.000Z" },
      },
    ]);
    expect(admissions).toBe(1);
  });

  /** @scenario "A batch item's full inputs are read again from its trace or conversation" */
  it("binds the read to the item's conversation over conversations", async () => {
    monitor = monitorOf(CONVERSATION_QUERY);

    const inputs = await service().resolveInputs({
      tenantId: PROJECT,
      inputs: await batchMarker(),
    });

    expect(inputs).toEqual({ question: "the full question of trace-1" });
    expect(pages[0]).toMatchObject({ traceIds: ["trace-1"], conversationIds: ["conversation-1"] });
  });

  /** @scenario "A batch item's full inputs are read again from its trace or conversation" */
  it("resolves any other stored inputs as before", async () => {
    expect(
      await service().resolveInputs({ tenantId: PROJECT, inputs: { question: "inline" } }),
    ).toEqual({ question: "inline" });
  });

  describe("when the evaluation reads tool calls the project restricts", () => {
    beforeEach(() => {
      readsTools = true;
    });

    /** @scenario "Only a background job reads a batch item's tool calls again under a tools restriction" */
    it("reads the inputs in full for an automation's background job", async () => {
      const inputs = await service().resolveInputsForBackgroundJob({
        tenantId: PROJECT,
        inputs: await batchMarker(),
      });

      expect(inputs).toEqual({ question: "the full question of trace-1" });
    });

    /** @scenario "Only a background job reads a batch item's tool calls again under a tools restriction" */
    it("answers the preview for a person's read", async () => {
      const inputs = await batchMarker();

      expect(await service().resolveInputs({ tenantId: PROJECT, inputs })).toEqual(inputs);
      expect(pages).toEqual([]);
    });
  });

  describe("when the read cannot run", () => {
    /** @scenario "A batch item whose inputs cannot be read again shows its preview" */
    it.each([
      ["the evaluation was deleted", () => (monitor = null)],
      ["the LangWatchQL limit refuses", () => (rateLimited = true)],
      ["the read fails", () => (hydrateFails = true)],
    ])("answers the marker and its preview when %s", async (_case, arrange) => {
      const marker = await batchMarker();
      arrange();

      const inputs = await service().resolveInputs({ tenantId: PROJECT, inputs: marker });

      expect(inputs).toEqual(marker);
      expect(readStoredEvaluationInputs(inputs)).toEqual({
        kind: "preview",
        preview: { previewOnly: true, preview: '{"question":"the full q"}', truncated: false },
      });
    });

    /** @scenario "A dataset row from a batch result waits for its inputs instead of writing none" */
    it("throws for a job when the LangWatchQL limit refuses, so it retries", async () => {
      const marker = await batchMarker();
      rateLimited = true;

      await expect(
        service().resolveInputsForBackgroundJob({ tenantId: PROJECT, inputs: marker }),
      ).rejects.toThrow(LangWatchQLRateLimitedError);
    });

    /** @scenario "A dataset row from a batch result waits for its inputs instead of writing none" */
    it("throws for a job when the read fails, so it retries", async () => {
      const marker = await batchMarker();
      hydrateFails = true;

      await expect(
        service().resolveInputsForBackgroundJob({ tenantId: PROJECT, inputs: marker }),
      ).rejects.toThrow("ClickHouse is down");
    });

    /** @scenario "A dataset row from a batch result waits for its inputs instead of writing none" */
    it("answers the marker for a job when the evaluation was deleted, as inputs that are gone", async () => {
      const marker = await batchMarker();
      monitor = null;

      expect(
        await service().resolveInputsForBackgroundJob({ tenantId: PROJECT, inputs: marker }),
      ).toEqual(marker);
    });
  });
});

function makeOffload() {
  return EvaluationInputsOffloadService.create({
    storage: ObjectStorageEvaluationInputRepository.create({
      objectStorage: memoryObjectStorage(),
    }),
    retention: { getPlatformDefaultRetentionDays: () => 90, findRetentionDays: async () => [] },
    config: {
      inlineMaxBytes: EVAL_INPUTS_INLINE_MAX_BYTES,
      hardCeilingBytes: EVAL_INPUTS_HARD_CEILING_BYTES,
      previewBytes: EVAL_INPUTS_PREVIEW_BYTES,
    },
  });
}

describe("the previous release reading a batch item's stored inputs", () => {
  /** @scenario "The previous release reads a batch item's stored inputs as a preview" */
  it("resolves the marker to itself with no object to fetch, then reads it as the preview", async () => {
    const marker = await storedInputsOf(batchCommand(), { question: "refund?" });

    const resolved = await makeOffload().resolveInputs({ tenantId: PROJECT, inputs: marker });

    expect(resolved).toEqual(marker);
    expect(readStoredEvaluationInputs(resolved)).toEqual({
      kind: "preview",
      preview: { previewOnly: true, preview: '{"question":"refund?"}', truncated: false },
    });
    expect(offloadedInputKeysOf({ tenantId: PROJECT, key: "", sha256: "" })).toEqual([]);
  });
});
