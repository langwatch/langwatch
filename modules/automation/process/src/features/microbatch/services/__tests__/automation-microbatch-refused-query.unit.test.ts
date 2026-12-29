/**
 * @see modules/automation/specs/trigger-query-microbatch.feature
 * A micro-batch run whose query the privacy settings refuse, over the memory queue and the real
 * refusal service.
 */
import {
  type AnalyticsApi,
  LangWatchQLNotPermittedError,
  type LangWatchQLProtections,
} from "@langwatch/analytics-contract";
import type { TriggerSummary } from "@langwatch/automation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fixedQueryFlag, microbatchPlan, monitorGateOver } from "../../../../__tests__/testing.ts";
import { MemoryAutomationMicrobatchQueueRepository } from "../../../../repositories/memory/memory.automation-microbatch-queue.repository.ts";
import {
  TRIGGER_MICROBATCH_MAX_QUEUED,
  TRIGGER_MICROBATCH_TICK_MS,
} from "../../../../rules/automation-microbatch.rules.ts";
import {
  OUTPUT_QUERY,
  outputHidden,
  refusalRig,
} from "../../../query-refusal/services/__tests__/automation-query-refusal.fixture.ts";
import { AutomationMicrobatchRunService } from "../automation-microbatch-run.service.ts";

const loggerWarn = vi.hoisted(() => vi.fn());

vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: loggerWarn, error: vi.fn() }),
}));

const PROJECT = "project-1";
const OCCURRED_AT = Date.UTC(2026, 11, 24, 9, 0, 0);
const FIRST_TICK = OCCURRED_AT + TRIGGER_MICROBATCH_TICK_MS;

const VISIBLE_QUERY = "SELECT TraceId FROM traces";

type Policy = "shows output" | "hides output" | "unreadable";

const SUMMARY: Omit<TriggerSummary, "id" | "projectId"> = {
  name: "Refund promises",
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
  query: OUTPUT_QUERY,
  matchPlan: microbatchPlan(),
};

describe("given a micro-batch automation whose query reads trace output", () => {
  let clock: number;
  let policy: Policy;
  let brokenShape: boolean;
  let queue: MemoryAutomationMicrobatchQueueRepository;
  let sent: string[];

  beforeEach(() => {
    clock = FIRST_TICK;
    policy = "hides output";
    brokenShape = false;
    queue = MemoryAutomationMicrobatchQueueRepository.create();
    sent = [];
    loggerWarn.mockClear();
  });

  function protections(): LangWatchQLProtections {
    const shown = policy === "shows output";
    return {
      catalogue: { permissions: [] },
      canSeeCosts: true,
      canSeeCapturedInput: shown,
      canSeeCapturedOutput: shown,
      ...(policy === "unreadable" ? { isContentPolicyUnreadable: true } : {}),
    };
  }

  /** The run and the refusals, over one automation in each project. */
  function rigFor(
    projectIds: readonly string[],
    options: { failsMail?: boolean; failsClear?: boolean; alsoVisible?: boolean } = {},
  ) {
    const rig = refusalRig({
      triggers: projectIds.flatMap((projectId) => [
        { id: `trigger-${projectId}`, projectId, name: SUMMARY.name },
        ...(options.alsoVisible
          ? [{ id: `visible-${projectId}`, projectId, name: "Every trace", query: VISIBLE_QUERY }]
          : []),
      ]),
      now: () => clock,
      ...options,
    });
    const runner = AutomationMicrobatchRunService.create({
      monitorGate: monitorGateOver([]),
      queue,
      triggers: {
        findActiveTraceTriggersForProject: async (projectId) =>
          [...rig.rows.values()]
            .filter((row) => row.projectId === projectId && row.active)
            .map((row) => ({ ...SUMMARY, id: row.id, projectId, query: row.query })),
      },
      queryFlag: fixedQueryFlag(true),
      analytics: createApiFixture<AnalyticsApi>({
        resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
        resolveSavedBackgroundQueryProtections: async () => protections(),
        assertLangWatchQLWithinBounds: async () => {},
        validateLangWatchQL: ({ protections: read, sql }) => {
          if (brokenShape) {
            throw new LangWatchQLNotPermittedError([
              {
                code: "WILDCARD_NOT_ALLOWED",
                message: "a wildcard is not allowed",
                clause: "filter",
                hint: "Select another column.",
              },
            ]);
          }
          if (sql !== VISIBLE_QUERY && !read.canSeeCapturedOutput) throw outputHidden();
          return { parameters: [], appFunctions: [] };
        },
        hydrateLangWatchQLTextPage: async ({ traceIds }) => ({
          rows: traceIds.map((id) => ({ TraceId: id })),
          isComplete: true,
        }),
      }),
      traces: createApiFixture<TraceApi>({
        findExistingTraceIds: async ({ traceIds }) => [...traceIds],
      }),
      triggerMatches: {
        send: async ({ traceId, triggerId }) => {
          sent.push(options.alsoVisible ? triggerId : traceId);
        },
      },
      refusals: options.failsClear
        ? {
            record: (refusal) => rig.refusals.record(refusal),
            clear: () => Promise.reject(new Error("the database went away")),
          }
        : rig.refusals,
      now: () => clock,
    });
    return { ...rig, runner };
  }

  async function queueTrace({ projectId, traceId }: { projectId: string; traceId: string }) {
    await queue.enqueue({
      projectId,
      subject: "traces",
      slot: traceId,
      entry: { traceId, evaluationId: null, occurredAt: OCCURRED_AT, ticks: 0 },
      now: OCCURRED_AT,
      maxQueued: TRIGGER_MICROBATCH_MAX_QUEUED,
    });
  }

  async function ticksOf(projectId: string): Promise<(number | undefined)[]> {
    const due = await queue.takeDue({
      projectId,
      subject: "traces",
      now: Number.MAX_SAFE_INTEGER,
      limit: 10,
    });
    return due.map(({ entry }) => entry?.ticks);
  }

  /** @scenario "A query that reads hidden output pauses on the second tick in a row that refuses it" */
  it("pauses it on the second refused tick and mails why, since when and what to do", async () => {
    const { runner, rows, mails, pauses } = rigFor([PROJECT]);
    await queueTrace({ projectId: PROJECT, traceId: "trace-a" });

    await runner.runProject({ projectId: PROJECT, tickAt: clock });
    expect(rows.get(`trigger-${PROJECT}`)).toMatchObject({ active: true, pausedReason: null });
    expect(mails).toEqual([]);

    clock += TRIGGER_MICROBATCH_TICK_MS;
    await runner.runProject({ projectId: PROJECT, tickAt: clock });

    expect(rows.get(`trigger-${PROJECT}`)).toMatchObject({
      active: false,
      pausedReason: "query_refused:output",
      pausedAt: new Date(OCCURRED_AT),
    });
    expect(pauses).toEqual(["query_refused"]);
    expect(mails).toEqual([
      {
        to: ["admin@example.com"],
        automationName: "Refund promises",
        projectName: "Support agent",
        withheld: "trace output",
        stoppedAt: "24 December 2026 at 09:00 UTC",
        actionUrl: `https://app.test/automations/trigger-${PROJECT}`,
      },
    ]);
    expect(sent).toEqual([]);
  });

  /** @scenario "A refused tick of an automation counts even when its run starts late" */
  it("pauses it on the next tick when the first one started late", async () => {
    const { runner, rows } = rigFor([PROJECT]);
    await queueTrace({ projectId: PROJECT, traceId: "trace-a" });

    clock = FIRST_TICK + 50_000;
    await runner.runProject({ projectId: PROJECT, tickAt: FIRST_TICK });
    clock = FIRST_TICK + TRIGGER_MICROBATCH_TICK_MS;
    await runner.runProject({ projectId: PROJECT, tickAt: clock });

    expect(rows.get(`trigger-${PROJECT}`)?.active).toBe(false);
  });

  /** @scenario "An unreadable privacy policy stops only the automations that read hidden content" */
  it("matches an automation that reads no hidden content while the policy is unreadable", async () => {
    const { runner } = rigFor([PROJECT], { alsoVisible: true });
    policy = "unreadable";
    await queueTrace({ projectId: PROJECT, traceId: "trace-a" });

    await runner.runProject({ projectId: PROJECT, tickAt: clock });

    expect(sent).toEqual([`visible-${PROJECT}`]);
    expect(await ticksOf(PROJECT)).toEqual([0]);
  });

  /** @scenario "One refused tick between two accepted ones pauses nothing" */
  it("stays active when an accepted tick comes between two refused ones", async () => {
    const { runner, rows, mails } = rigFor([PROJECT]);
    for (const [index, next] of (
      ["hides output", "shows output", "hides output"] as const
    ).entries()) {
      policy = next;
      await queueTrace({ projectId: PROJECT, traceId: `trace-${index}` });
      await runner.runProject({ projectId: PROJECT, tickAt: clock });
      clock += TRIGGER_MICROBATCH_TICK_MS;
    }

    expect(rows.get(`trigger-${PROJECT}`)?.active).toBe(true);
    expect(mails).toEqual([]);
  });

  /** @scenario "An accepted tick whose reset fails is read again" */
  it("keeps the ids due, and counts no tick, when an accepted tick cannot reset the refusal", async () => {
    const rig = rigFor([PROJECT], { failsClear: true });
    policy = "shows output";
    await queueTrace({ projectId: PROJECT, traceId: "trace-a" });

    await rig.runner.runProject({ projectId: PROJECT, tickAt: clock });

    expect(sent).toEqual([]);
    expect(await ticksOf(PROJECT)).toEqual([0]);
  });

  /** @scenario "An unreadable privacy policy pauses nothing in any project" */
  it("pauses nothing in 50 projects while the policy is unreadable, then matches every trace", async () => {
    const projects = Array.from({ length: 50 }, (_, index) => `project-${index}`);
    const { runner, rows, mails } = rigFor(projects);
    for (const projectId of projects) await queueTrace({ projectId, traceId: `of-${projectId}` });

    policy = "unreadable";
    for (let tick = 0; tick < 3; tick++) {
      for (const projectId of projects) await runner.runProject({ projectId, tickAt: clock });
      clock += TRIGGER_MICROBATCH_TICK_MS;
    }

    expect([...rows.values()].filter((row) => !row.active)).toEqual([]);
    expect(mails).toEqual([]);
    for (const projectId of projects) expect(await ticksOf(projectId)).toEqual([0]);

    policy = "shows output";
    for (const projectId of projects) await runner.runProject({ projectId, tickAt: clock });
    expect(sent.toSorted()).toEqual(projects.map((id) => `of-${id}`).toSorted());
  });

  /** @scenario "A query refused for its own shape is not paused as a privacy refusal" */
  it("stays active when the query is refused for its own shape", async () => {
    brokenShape = true;
    const { runner, rows, mails } = rigFor([PROJECT]);
    await queueTrace({ projectId: PROJECT, traceId: "trace-a" });

    await runner.runProject({ projectId: PROJECT, tickAt: clock });
    clock += TRIGGER_MICROBATCH_TICK_MS;
    await runner.runProject({ projectId: PROJECT, tickAt: clock });

    expect(rows.get(`trigger-${PROJECT}`)?.active).toBe(true);
    expect(mails).toEqual([]);
    expect(loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ triggerId: `trigger-${PROJECT}`, code: "lwql_not_permitted" }),
      "A trigger's micro-batch pass failed; its ids count one tick",
    );
  });

  /** @scenario "The email that cannot be sent does not undo the pause" */
  it("stays paused when the email fails", async () => {
    const { runner, rows } = rigFor([PROJECT], { failsMail: true });
    await queueTrace({ projectId: PROJECT, traceId: "trace-a" });

    await runner.runProject({ projectId: PROJECT, tickAt: clock });
    clock += TRIGGER_MICROBATCH_TICK_MS;
    await runner.runProject({ projectId: PROJECT, tickAt: clock });

    expect(rows.get(`trigger-${PROJECT}`)?.active).toBe(false);
  });
});
