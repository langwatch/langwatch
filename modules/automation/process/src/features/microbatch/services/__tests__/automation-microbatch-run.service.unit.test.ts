/**
 * @see modules/automation/specs/trigger-query-microbatch.feature
 * One project's trigger micro-batch run over the memory queue, with the page pass answered from a
 * table of rows per trace.
 */
import {
  type AnalyticsApi,
  LangWatchQLRateLimitedError,
  LangWatchQLResultTooLargeError,
} from "@langwatch/analytics-contract";
import {
  TRIGGER_EVALUATION_ORIGIN_GUARD,
  type TriggerSummary,
} from "@langwatch/automation-contract";
import type { Monitor } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { beforeEach, describe, expect, it } from "vitest";

import {
  refuseHiddenTools,
  TOOLS_RESTRICTED_PROJECT,
} from "../../../../__tests__/fixtures/tools-restricted-project.fixture.ts";
import {
  fixedQueryFlag,
  followUpMonitor,
  microbatchPlan,
  monitorGateOver,
  NO_QUERY_REFUSALS,
} from "../../../../__tests__/testing.ts";
import { MemoryAutomationMicrobatchQueueRepository } from "../../../../repositories/memory/memory.automation-microbatch-queue.repository.ts";
import {
  TRIGGER_MICROBATCH_MAX_QUEUED,
  TRIGGER_MICROBATCH_TICK_MS,
} from "../../../../rules/automation-microbatch.rules.ts";
import { triggerMatchPathFor } from "../../../../rules/trigger-match-path.rules.ts";
import type { AutomationTriggerMatchRecorder } from "../../../settlement/services/automation-trigger-match-dispatcher.service.ts";
import { AutomationMicrobatchRunService } from "../automation-microbatch-run.service.ts";

const PROJECT = "project-1";
const QUERY =
  "SELECT TraceId FROM traces WHERE positionCaseInsensitive(CapturedOutput, 'refund') > 0";
const OCCURRED_AT = Date.UTC(2026, 11, 18, 10, 0, 0);

type Sent = Parameters<AutomationTriggerMatchRecorder["send"]>[0];

function trigger(overrides: Partial<TriggerSummary> = {}): TriggerSummary {
  return {
    id: "trigger-1",
    projectId: PROJECT,
    name: "Refunds",
    action: "SEND_EMAIL",
    triggerKind: "AUTOMATION",
    actionParams: {},
    filters: {},
    filterQuery: null,
    alertType: null,
    message: null,
    customGraphId: null,
    notificationCadence: "immediate",
    traceDebounceMs: 0,
    templates: {
      slackTemplateType: null,
      slackTemplate: null,
      emailSubjectTemplate: null,
      emailBodyTemplate: null,
    },
    query: QUERY,
    matchPlan: microbatchPlan(),
    ...overrides,
  };
}

describe("AutomationMicrobatchRunService", () => {
  let queue: MemoryAutomationMicrobatchQueueRepository;
  /** Traces whose page row comes back. */
  let matching: Set<string>;
  /** Traces in trace_summaries. */
  let projected: Set<string>;
  /** Most traces one pass reads before it is refused as too large. */
  let resultCap: number | undefined;
  let isRateLimited: boolean;
  /** Rows a pass returns in place of one `TraceId` row per matching trace. */
  let rowsOf: ((traceIds: readonly string[]) => Record<string, unknown>[]) | undefined;
  /** Runs once a pass has read, as if its traces moved on while it ran. */
  let afterPage: (() => Promise<void>) | undefined;
  let pageSizes: number[];
  /** The statement each pass ran. */
  let ranSql: string[];
  let sent: Sent[];
  let clock: number;

  beforeEach(() => {
    queue = MemoryAutomationMicrobatchQueueRepository.create();
    matching = new Set();
    projected = new Set();
    resultCap = undefined;
    isRateLimited = false;
    rowsOf = undefined;
    afterPage = undefined;
    pageSizes = [];
    ranSql = [];
    sent = [];
    clock = OCCURRED_AT + TRIGGER_MICROBATCH_TICK_MS;
  });

  function runner({
    triggers = [trigger()],
    flagOn = true,
    monitors = [],
  }: { triggers?: TriggerSummary[]; flagOn?: boolean; monitors?: Monitor[] } = {}) {
    const analytics = createApiFixture<AnalyticsApi>({
      resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
      ...TOOLS_RESTRICTED_PROJECT,
      assertLangWatchQLWithinBounds: async () => {
        if (isRateLimited) throw new LangWatchQLRateLimitedError({ retryAfterSeconds: 30 });
      },
      validateLangWatchQL: ({ protections }) => {
        refuseHiddenTools(protections);
        return { parameters: [], appFunctions: [] };
      },
      hydrateLangWatchQLTextPage: async ({ traceIds, sql }) => {
        pageSizes.push(traceIds.length);
        ranSql.push(sql);
        if (resultCap !== undefined && traceIds.length > resultCap) {
          throw new LangWatchQLResultTooLargeError(8_000_000);
        }
        const rows =
          rowsOf?.(traceIds) ??
          traceIds.filter((id) => matching.has(id)).map((id) => ({ TraceId: id }));
        await afterPage?.();
        return { rows, isComplete: true };
      },
    });
    const traces = createApiFixture<TraceApi>({
      findExistingTraceIds: async ({ traceIds }) => traceIds.filter((id) => projected.has(id)),
    });
    return AutomationMicrobatchRunService.create({
      monitorGate: monitorGateOver(monitors),
      queue,
      triggers: { findActiveTraceTriggersForProject: async () => triggers },
      queryFlag: fixedQueryFlag(flagOn),
      analytics,
      traces,
      triggerMatches: {
        send: async (input) => {
          sent.push(input);
        },
      },
      refusals: NO_QUERY_REFUSALS,
      now: () => clock,
    });
  }

  async function queueTraces(traceIds: string[]) {
    for (const traceId of traceIds) {
      await queue.enqueue({
        projectId: PROJECT,
        subject: "traces",
        slot: traceId,
        entry: { traceId, evaluationId: null, occurredAt: OCCURRED_AT, ticks: 0 },
        now: OCCURRED_AT,
        maxQueued: TRIGGER_MICROBATCH_MAX_QUEUED,
      });
    }
  }

  async function queueResult(input: { traceId: string; evaluationId: string }) {
    await queue.enqueue({
      projectId: PROJECT,
      subject: "evaluations",
      slot: input.evaluationId,
      entry: { ...input, occurredAt: OCCURRED_AT, ticks: 0 },
      now: OCCURRED_AT,
      maxQueued: TRIGGER_MICROBATCH_MAX_QUEUED,
    });
  }

  async function queuedIds(subject: "traces" | "evaluations" = "traces") {
    const due = await queue.takeDue({
      projectId: PROJECT,
      subject,
      now: Number.MAX_SAFE_INTEGER,
      limit: 100,
    });
    return due.map(({ slot }) => slot).toSorted();
  }

  describe("given a micro-batch trigger and three queued traces", () => {
    /** @scenario "A tick runs the trigger's query over the queued traces and records each match" */
    it("records the matched trace with the mark and lets the projected rest go", async () => {
      await queueTraces(["trace-a", "trace-b", "trace-c"]);
      matching = new Set(["trace-b"]);
      projected = new Set(["trace-a", "trace-b", "trace-c"]);

      await runner().runProject({ projectId: PROJECT, tickAt: clock });

      expect(pageSizes).toEqual([3]);
      expect(sent).toEqual([
        expect.objectContaining({
          tenantId: PROJECT,
          triggerId: "trigger-1",
          traceId: "trace-b",
          occurredAt: OCCURRED_AT,
          actionClass: "notify",
          confirmedBy: "microbatch",
        }),
      ]);
      expect(await queuedIds()).toEqual([]);
      expect(await queue.findProjects({ limit: 10 })).toEqual([]);
    });
  });

  describe("given a trigger whose query reads tool calls the project restricts", () => {
    /** @scenario "A saved automation keeps matching in a project that restricts tool calls" */
    it("records the match", async () => {
      await queueTraces(["trace-a"]);
      matching = new Set(["trace-a"]);
      projected = new Set(["trace-a"]);
      const query = QUERY.replace("TraceId", "TraceId, llm_messages(TraceId) AS messages");

      await runner({ triggers: [trigger({ query })] }).runProject({
        projectId: PROJECT,
        tickAt: clock,
      });

      expect(sent.map((match) => match.traceId)).toEqual(["trace-a"]);
    });
  });

  describe("given a micro-batch dataset trigger with a sample rate of 0.5", () => {
    /** @scenario "The micro-batch applies the sample rate before it records a match" */
    it("records only the matched trace whose id hashes under the rate", async () => {
      // FNV-1a: "trace-1" hashes to about 0.47, "trace-10" to about 0.93.
      await queueTraces(["trace-1", "trace-10"]);
      matching = new Set(["trace-1", "trace-10"]);
      projected = new Set(["trace-1", "trace-10"]);
      const dataset = trigger({
        action: "ADD_TO_DATASET",
        actionParams: { datasetId: "dataset-1", sampleRate: 0.5 },
      });

      await runner({ triggers: [dataset] }).runProject({ projectId: PROJECT, tickAt: clock });

      expect(sent.map(({ traceId }) => traceId)).toEqual(["trace-1"]);
      expect(await queuedIds()).toEqual([]);
    });
  });

  describe("given a micro-batch trigger that follows up on an online evaluation", () => {
    /** @scenario "The micro-batch leaves out a trigger whose evaluation is gone" */
    it("runs only the trigger whose evaluation still exists", async () => {
      await queueTraces(["trace-a"]);
      matching = new Set(["trace-a"]);
      projected = new Set(["trace-a"]);
      const triggers = [
        trigger({ id: "trigger-gone", monitorId: "monitor-gone" }),
        trigger({ id: "trigger-live", monitorId: "monitor-live" }),
      ];

      await runner({ triggers, monitors: [followUpMonitor({ id: "monitor-live" })] }).runProject({
        projectId: PROJECT,
        tickAt: clock,
      });

      expect(sent.map((match) => match.triggerId)).toEqual(["trigger-live"]);
    });
  });

  describe("given four queued traces and a pass refused for its result size", () => {
    /** @scenario "A pass refused as too large is read again in halves" */
    it("reads them again in two passes of two and records the matches of both", async () => {
      await queueTraces(["trace-a", "trace-b", "trace-c", "trace-d"]);
      matching = new Set(["trace-a", "trace-d"]);
      projected = new Set(["trace-a", "trace-b", "trace-c", "trace-d"]);
      resultCap = 2;

      await runner().runProject({ projectId: PROJECT, tickAt: clock });

      expect(pageSizes).toEqual([4, 2, 2]);
      expect(sent.map((match) => match.traceId).toSorted()).toEqual(["trace-a", "trace-d"]);
      expect(await queuedIds()).toEqual([]);
    });
  });

  describe("given a queued trace with no row that is not projected yet", () => {
    /** @scenario "A trace not projected yet is checked again for up to 3 ticks, then dropped" */
    it("keeps it after the first and second tick and drops it after the third", async () => {
      await queueTraces(["trace-late"]);
      const run = runner();

      await run.runProject({ projectId: PROJECT, tickAt: clock });
      expect(await queuedIds()).toEqual(["trace-late"]);

      clock += TRIGGER_MICROBATCH_TICK_MS;
      await run.runProject({ projectId: PROJECT, tickAt: clock });
      expect(await queuedIds()).toEqual(["trace-late"]);

      clock += TRIGGER_MICROBATCH_TICK_MS;
      await run.runProject({ projectId: PROJECT, tickAt: clock });
      expect(await queuedIds()).toEqual([]);
      expect(pageSizes).toEqual([1, 1, 1]);
      expect(sent).toEqual([]);
    });
  });

  describe("given two micro-batch triggers and a project past its per-minute limit", () => {
    /** @scenario "A project past its per-minute LangWatchQL limit stops its run" */
    it("runs no pass, records nothing and keeps every trace with no tick counted", async () => {
      await queueTraces(["trace-a", "trace-b"]);
      matching = new Set(["trace-a"]);
      isRateLimited = true;
      const run = runner({ triggers: [trigger(), trigger({ id: "trigger-2" })] });

      await run.runProject({ projectId: PROJECT, tickAt: clock });

      expect(pageSizes).toEqual([]);
      expect(sent).toEqual([]);
      const due = await queue.takeDue({
        projectId: PROJECT,
        subject: "traces",
        now: clock,
        limit: 10,
      });
      expect(due.map(({ entry }) => entry?.ticks)).toEqual([0, 0]);
    });
  });

  describe("given the flag is off for the project", () => {
    /** @scenario "With the flag off nothing is queued and nothing runs" */
    it("queues nothing, runs no statement and keeps the queue until it expires", async () => {
      expect(triggerMatchPathFor({ trigger: trigger(), queryFlagOn: false }).kind).not.toBe(
        "microbatch",
      );
      await queueTraces(["trace-a"]);
      matching = new Set(["trace-a"]);

      await runner({ flagOn: false }).runProject({ projectId: PROJECT, tickAt: clock });

      expect(pageSizes).toEqual([]);
      expect(sent).toEqual([]);
      expect(await queuedIds()).toEqual(["trace-a"]);
    });
  });

  describe("given a queued trace projected only after its pass read nothing", () => {
    /** @scenario "A trace projected only after its pass read nothing stays queued" */
    it("keeps it for the next tick, since the pass never read it", async () => {
      await queueTraces(["trace-late"]);
      afterPage = async () => {
        projected.add("trace-late");
      };

      await runner().runProject({ projectId: PROJECT, tickAt: clock });

      expect(sent).toEqual([]);
      expect(await queuedIds()).toEqual(["trace-late"]);
    });
  });

  describe("given later activity on a queued trace while its pass runs", () => {
    /** @scenario "Activity queued while a run reads an id is kept for the next read" */
    it("keeps the trace queued for the next read, as one slot", async () => {
      await queueTraces(["trace-a"]);
      projected = new Set(["trace-a"]);
      afterPage = async () => {
        afterPage = undefined;
        await queueTraces(["trace-a"]);
      };

      await runner().runProject({ projectId: PROJECT, tickAt: clock });

      expect(sent).toEqual([]);
      expect(await queuedIds()).toEqual(["trace-a"]);
    });
  });

  describe("given an evaluations micro-batch trigger and one queued result", () => {
    const CONDITION = "positionCaseInsensitive(CapturedOutput, 'refund') > 0";
    const onResults = (id = "trigger-1") =>
      trigger({
        id,
        query: `SELECT TraceId, EvaluationId FROM evaluations WHERE ${CONDITION}`,
        matchPlan: microbatchPlan("evaluations"),
      });

    /** @scenario "Backfill and audit results never fire from the micro-batch" */
    it("runs the statement with the origin guard on its own WHERE", async () => {
      await queueResult({ traceId: "trace-1", evaluationId: "e-new" });
      rowsOf = () => [];

      await runner({ triggers: [onResults()] }).runProject({ projectId: PROJECT, tickAt: clock });

      expect(ranSql).toEqual([
        `SELECT TraceId, EvaluationId FROM evaluations WHERE ${TRIGGER_EVALUATION_ORIGIN_GUARD} AND (${CONDITION})`,
      ]);
    });

    /** @scenario "A result row matches only its own queued result" */
    it("matches no queued result from another result of the same trace", async () => {
      await queueResult({ traceId: "trace-1", evaluationId: "e-new" });
      rowsOf = () => [{ TraceId: "trace-1", EvaluationId: "e-old" }];

      await runner({ triggers: [onResults()] }).runProject({ projectId: PROJECT, tickAt: clock });

      expect(sent).toEqual([]);
      expect(await queuedIds("evaluations")).toEqual(["e-new"]);
    });

    /** @scenario "A result row matches only its own queued result" */
    it("matches no queued result from a row whose EvaluationId is empty", async () => {
      await queueResult({ traceId: "trace-1", evaluationId: "e-new" });
      rowsOf = () => [{ TraceId: "trace-1", EvaluationId: null }];

      await runner({ triggers: [onResults()] }).runProject({ projectId: PROJECT, tickAt: clock });

      expect(sent).toEqual([]);
      expect(await queuedIds("evaluations")).toEqual(["e-new"]);
    });

    /** @scenario "A stored statement that selects no EvaluationId still matches its trace's results" */
    it("matches its trace's result for a stored statement that selects no EvaluationId", async () => {
      await queueResult({ traceId: "trace-1", evaluationId: "e-new" });
      rowsOf = () => [{ TraceId: "trace-1" }];

      await runner({ triggers: [onResults()] }).runProject({ projectId: PROJECT, tickAt: clock });

      expect(sent.map((match) => match.traceId)).toEqual(["trace-1"]);
      expect(await queuedIds("evaluations")).toEqual([]);
    });

    it("lets its own result go once its row names it", async () => {
      await queueResult({ traceId: "trace-1", evaluationId: "e-new" });
      rowsOf = () => [{ TraceId: "trace-1", EvaluationId: "e-new" }];

      await runner({ triggers: [onResults()] }).runProject({ projectId: PROJECT, tickAt: clock });

      expect(sent.map((match) => match.traceId)).toEqual(["trace-1"]);
      expect(await queuedIds("evaluations")).toEqual([]);
    });

    /** @scenario "A queued id leaves only once every micro-batch trigger has read it" */
    it("reads a result matched by only one trigger once more, then lets it go", async () => {
      await queueResult({ traceId: "trace-1", evaluationId: "e-new" });
      let pass = 0;
      rowsOf = () => (pass++ % 2 === 1 ? [{ TraceId: "trace-1", EvaluationId: "e-new" }] : []);
      const run = runner({ triggers: [onResults("trigger-a"), onResults("trigger-b")] });

      await run.runProject({ projectId: PROJECT, tickAt: clock });
      expect(sent.map((match) => match.triggerId)).toEqual(["trigger-b"]);
      expect(await queuedIds("evaluations")).toEqual(["e-new"]);

      clock += TRIGGER_MICROBATCH_TICK_MS;
      await run.runProject({ projectId: PROJECT, tickAt: clock });
      expect(await queuedIds("evaluations")).toEqual([]);
    });
  });
});
