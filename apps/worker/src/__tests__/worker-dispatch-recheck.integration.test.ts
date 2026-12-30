/**
 * @vitest-environment node
 * @see specs/automations/process-manager-dispatch.feature
 * The worker booted as main.ts boots it, wholly live over the local Postgres, Redis and a
 * migrated ClickHouse (ARCHITECTURE.md §7: one tier per process). Secrets are synthetic.
 */
import { AnnotationApi } from "@langwatch/annotation-contract";
import { AutomationApi } from "@langwatch/automation-contract";
import { EvaluationApi } from "@langwatch/evaluation-contract";
import { generate } from "@langwatch/ksuid";
import { OrganizationApi } from "@langwatch/organization-contract";
import { ProjectApi } from "@langwatch/project-contract";
import { TraceApi } from "@langwatch/trace-contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  bootIsolatedLiveWorker,
  liveStoresConfigured,
  type LiveWorker,
} from "./worker-live.fixture.ts";

/** This suite's own Redis database, so no other process takes its jobs. */
const REDIS_DB_INDEX = "9";

const USER_ID = "user-dispatch-recheck";
const FAILING_MONITOR = "monitor-failing";
const PASSING_MONITOR = "monitor-passing";
const REWRITTEN_MONITOR = "monitor-rewritten";
/** Two settlement wake scans: a dropped match dispatches alongside its confirmed siblings. */
const DROP_MARGIN_MS = 10_000;

describe.skipIf(!liveStoresConfigured)(
  "given the worker settles evaluation-filtered automations",
  () => {
    let worker: LiveWorker;
    let projectId: string;
    const traceId = `trace-${generate("test").toString()}`;
    const triggers: Record<string, string> = {};
    /** Each automation's own annotation queue: where its action stores the trace. */
    const queues: Record<string, string> = {};

    /** What the automation spent of its daily ceiling: a slot is taken only once confirmed. */
    const spend = async (name: string): Promise<number> => {
      const status = await worker.application
        .service(AutomationApi)
        .readDailyCapStatus({ projectId });
      return status.counts[triggers[name]!]?.count ?? 0;
    };

    /** The traces the automation's action put on its queue. */
    const queued = async (name: string): Promise<string[]> => {
      const items = await worker.application.service(AnnotationApi).listQueueItems({ projectId });
      return items
        .filter(({ annotationQueueId }) => annotationQueueId === queues[name])
        .map((item) => item.traceId);
    };

    beforeAll(async () => {
      worker = await bootIsolatedLiveWorker({ redisDbIndex: REDIS_DB_INDEX });
      const { organization, team } = await worker.application
        .service(OrganizationApi)
        .createForProvisioning({ name: `Dispatch Recheck ${generate("test").toString()}` });
      const project = await worker.application.service(ProjectApi).create(
        {
          organizationId: organization.id,
          teamId: team.id,
          name: "Dispatch Recheck Project",
          language: "python",
          framework: "openai",
        },
        { id: USER_ID },
      );
      projectId = project.id;

      await worker.application.service(TraceApi).recordSpan({
        tenantId: projectId,
        occurredAt: Date.now(),
        span: {
          traceId,
          spanId: "span-1",
          name: "test-span",
          kind: 1,
          startTimeUnixNano: `${Date.now() - 2000}000000`,
          endTimeUnixNano: `${Date.now()}000000`,
          attributes: [{ key: "langwatch.input", value: { stringValue: "hello" } }],
          events: [],
          links: [],
          status: {},
          droppedAttributesCount: 0,
          droppedEventsCount: 0,
          droppedLinksCount: 0,
        },
        resource: { attributes: [] },
        instrumentationScope: { name: "test-scope" },
      });
      await vi.waitFor(
        async () => {
          const summary = await worker.application
            .service(TraceApi)
            .findSummary({ projectId, traceId });
          if (summary === null) throw new Error(`trace ${traceId} has not folded yet`);
        },
        { timeout: 60_000, interval: 500 },
      );

      const automations = worker.application.service(AutomationApi);
      const conditions: Record<
        string,
        { filters: Record<string, unknown> } | { filterQuery: string }
      > = {
        matchingVerdict: { filters: { "evaluations.passed": { [FAILING_MONITOR]: ["false"] } } },
        evaluatorOnly: { filters: { "evaluations.evaluator_id": [PASSING_MONITOR] } },
        oppositeVerdict: { filters: { "evaluations.passed": { [PASSING_MONITOR]: ["false"] } } },
        laterVerdict: { filters: { "evaluations.passed": { [REWRITTEN_MONITOR]: ["true"] } } },
        earlierVerdict: { filters: { "evaluations.passed": { [REWRITTEN_MONITOR]: ["false"] } } },
        hasEval: { filterQuery: "has:eval" },
      };
      for (const [name, condition] of Object.entries(conditions)) {
        const queue = await worker.application.service(AnnotationApi).configure({
          projectId,
          name,
          description: "",
          userIds: [],
          scoreTypeIds: [],
        });
        queues[name] = queue.id;
        const trigger = await automations.create({
          projectId,
          name,
          action: "ADD_TO_ANNOTATION_QUEUE",
          actionParams: {
            annotators: [{ id: `queue-${queue.id}`, name }],
            createdByUserId: USER_ID,
          },
          notificationCadence: "immediate",
          traceDebounceMs: 0,
          ...condition,
        });
        triggers[name] = trigger.id;
      }

      // Each terminal report wakes evaluation's subscriber, which records the matches.
      const evaluations = worker.application.service(EvaluationApi);
      const report = (overrides: {
        evaluationId: string;
        evaluatorId: string;
        passed: boolean;
        occurredAt: number;
      }) =>
        evaluations.reportEvaluation({
          tenantId: projectId,
          evaluatorType: "test/evaluator",
          evaluatorName: "Test Evaluator",
          traceId,
          status: "processed",
          score: overrides.passed ? 1 : 0,
          ...overrides,
        });
      const now = Date.now();
      const rewritten = `eval-${generate("test").toString()}`;
      await report({
        evaluationId: `eval-${generate("test").toString()}`,
        evaluatorId: FAILING_MONITOR,
        passed: false,
        occurredAt: now,
      });
      await report({
        evaluationId: `eval-${generate("test").toString()}`,
        evaluatorId: PASSING_MONITOR,
        passed: true,
        occurredAt: now,
      });
      // One evaluation rewritten in place: failed first, passed on the rerun.
      await report({
        evaluationId: rewritten,
        evaluatorId: REWRITTEN_MONITOR,
        passed: false,
        occurredAt: now,
      });
      await report({
        evaluationId: rewritten,
        evaluatorId: REWRITTEN_MONITOR,
        passed: true,
        occurredAt: now + 1000,
      });

      // Every confirmed automation has dispatched; its dropped siblings settle with them.
      await vi.waitFor(
        async () => {
          for (const name of ["matchingVerdict", "evaluatorOnly", "laterVerdict", "hasEval"]) {
            if ((await queued(name)).length === 0)
              throw new Error(`${name} has not stored its result yet`);
          }
        },
        { timeout: 120_000, interval: 1000 },
      );
      await new Promise((resolve) => setTimeout(resolve, DROP_MARGIN_MS));
    }, 400_000);

    afterAll(async () => {
      await worker?.close();
    });

    describe("when the trace holds the verdict the filter asks for", () => {
      /** @scenario "An evaluation-filtered automation is confirmed at dispatch" */
      it("confirms the match with one of the daily ceiling and stores its result", async () => {
        expect(await spend("matchingVerdict")).toBe(1);
        expect(await queued("matchingVerdict")).toEqual([traceId]);
      });

      /** @scenario "An evaluation-filtered automation is confirmed at dispatch" */
      it("confirms a filter that only names the evaluator", async () => {
        expect(await spend("evaluatorOnly")).toBe(1);
        expect(await queued("evaluatorOnly")).toEqual([traceId]);
      });
    });

    describe("when the trace holds the opposite verdict", () => {
      /** @scenario "An evaluation-filtered automation is confirmed at dispatch" */
      it("drops the match", async () => {
        expect(await spend("oppositeVerdict")).toBe(0);
        expect(await queued("oppositeVerdict")).toEqual([]);
      });
    });

    describe("when an evaluation was rewritten with the opposite verdict", () => {
      /** @scenario "An evaluation-filtered automation is confirmed at dispatch" */
      it("confirms a filter asking for the later verdict", async () => {
        expect(await spend("laterVerdict")).toBe(1);
        expect(await queued("laterVerdict")).toEqual([traceId]);
      });

      /** @scenario "An evaluation-filtered automation is confirmed at dispatch" */
      it("drops a filter asking for the earlier verdict", async () => {
        expect(await spend("earlierVerdict")).toBe(0);
        expect(await queued("earlierVerdict")).toEqual([]);
      });
    });

    describe("when the automation's query reads evaluations", () => {
      /** @scenario "An evaluation-filtered automation is confirmed at dispatch" */
      it("confirms has:eval on a trace with evaluation runs", async () => {
        expect(await spend("hasEval")).toBe(1);
        expect(await queued("hasEval")).toEqual([traceId]);
      });
    });
  },
);
