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
import type { TriggerSummary } from "@langwatch/automation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { fixedQueryFlag, microbatchPlan } from "../../../../__tests__/testing.ts";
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
  let pageSizes: number[];
  let sent: Sent[];
  let clock: number;

  beforeEach(() => {
    queue = MemoryAutomationMicrobatchQueueRepository.create();
    matching = new Set();
    projected = new Set();
    resultCap = undefined;
    isRateLimited = false;
    pageSizes = [];
    sent = [];
    clock = OCCURRED_AT + TRIGGER_MICROBATCH_TICK_MS;
  });

  function runner({
    triggers = [trigger()],
    flagOn = true,
  }: { triggers?: TriggerSummary[]; flagOn?: boolean } = {}) {
    const analytics = createApiFixture<AnalyticsApi>({
      resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
      resolveProjectProtections: async () => ({
        catalogue: { permissions: [] },
        canSeeCosts: true,
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
      }),
      assertLangWatchQLWithinBounds: async () => {
        if (isRateLimited) throw new LangWatchQLRateLimitedError({ retryAfterSeconds: 30 });
      },
      validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
      hydrateLangWatchQLTextPage: async ({ traceIds }) => {
        pageSizes.push(traceIds.length);
        if (resultCap !== undefined && traceIds.length > resultCap) {
          throw new LangWatchQLResultTooLargeError(8_000_000);
        }
        const rows = traceIds.filter((id) => matching.has(id)).map((id) => ({ TraceId: id }));
        return { rows, isComplete: true };
      },
    });
    const traces = createApiFixture<TraceApi>({
      findExistingTraceIds: async ({ traceIds }) => traceIds.filter((id) => projected.has(id)),
    });
    return AutomationMicrobatchRunService.create({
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

  async function queuedIds() {
    const due = await queue.takeDue({
      projectId: PROJECT,
      subject: "traces",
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

      await runner().runProject({ projectId: PROJECT });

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

  describe("given four queued traces and a pass refused for its result size", () => {
    /** @scenario "A pass refused as too large is read again in halves" */
    it("reads them again in two passes of two and records the matches of both", async () => {
      await queueTraces(["trace-a", "trace-b", "trace-c", "trace-d"]);
      matching = new Set(["trace-a", "trace-d"]);
      projected = new Set(["trace-a", "trace-b", "trace-c", "trace-d"]);
      resultCap = 2;

      await runner().runProject({ projectId: PROJECT });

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

      await run.runProject({ projectId: PROJECT });
      expect(await queuedIds()).toEqual(["trace-late"]);

      clock += TRIGGER_MICROBATCH_TICK_MS;
      await run.runProject({ projectId: PROJECT });
      expect(await queuedIds()).toEqual(["trace-late"]);

      clock += TRIGGER_MICROBATCH_TICK_MS;
      await run.runProject({ projectId: PROJECT });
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

      await run.runProject({ projectId: PROJECT });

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

      await runner({ flagOn: false }).runProject({ projectId: PROJECT });

      expect(pageSizes).toEqual([]);
      expect(sent).toEqual([]);
      expect(await queuedIds()).toEqual(["trace-a"]);
    });
  });
});
