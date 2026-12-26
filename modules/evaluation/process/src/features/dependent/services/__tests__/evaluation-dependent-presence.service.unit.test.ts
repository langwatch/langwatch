/**
 * A reported result says whether an online evaluation runs after its evaluator, so a result
 * nothing runs after mints no dependentEvaluations job. ADR-254.
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-dependent.feature
 */
import {
  EVALUATION_REPORTED_EVENT_TYPE,
  type EvaluationProcessingEvent,
  type ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import type { MonitorApi, MonitorDependent } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ErasedTraces } from "../../../../__tests__/support/erased-traces.fixture.ts";
import {
  call,
  column,
  literal,
  planOf,
  queryMonitor,
  traceIdIn,
} from "../../../../__tests__/support/evaluation-query-match.fixtures.ts";
import { mayHaveDependents } from "../../../../eventing/evaluation-processing-definition.pipeline.ts";
import { EvaluationErasedTraceService } from "../../../../services/evaluation-erased-trace.service.ts";
import { EvaluationReportedEventService } from "../../../../services/evaluation-reported-event.service.ts";
import { EvaluationDependentPresenceService } from "../evaluation-dependent-presence.service.ts";

const UPSTREAM = "monitor-task-resolved";

const command: ExecuteEvaluationCommandData = {
  tenantId: "tenant-1",
  traceId: "trace-1",
  evaluationId: "eval-1",
  evaluatorId: UPSTREAM,
  evaluatorType: "langevals/llm_boolean",
  occurredAt: 1_700_000_000_000,
};

const dependent: MonitorDependent = {
  monitor: queryMonitor({
    plan: planOf([
      traceIdIn("evaluations", [call("equals", column("EvaluatorId"), literal(UPSTREAM))]),
    ]),
  }),
  chainPlace: 2,
};

/** A project's monitors as the presence check reads them, changeable between results. */
class Monitors {
  dependents: MonitorDependent[] = [];
  failing = false;
  microbatch: "on" | "off" | "unreadable" = "on";
  reads = 0;

  readonly api = createApiFixture<MonitorApi>({
    findDependents: async () => {
      this.reads += 1;
      if (this.failing) throw new Error("postgres is down");
      return this.dependents;
    },
  });

  readonly flag = {
    isOnStrictly: async (_projectId: string) => {
      if (this.microbatch === "unreadable") throw new Error("the flag store is down");
      return this.microbatch === "on";
    },
  };
}

function reporting(monitors: Monitors): EvaluationReportedEventService {
  return EvaluationReportedEventService.create({
    inputsOffload: { offload: async ({ inputs }) => inputs },
    erasedTraces: EvaluationErasedTraceService.create({ traces: new ErasedTraces().api }),
    dependents: EvaluationDependentPresenceService.create({
      monitors: monitors.api,
      flag: monitors.flag,
    }),
  });
}

async function recorded(monitors: Monitors): Promise<EvaluationProcessingEvent> {
  const [event] = await reporting(monitors).emit(command, { status: "processed", passed: true });
  return event!;
}

function reportedWith(data: Record<string, unknown>): EvaluationProcessingEvent {
  return {
    id: "event-1",
    aggregateId: "eval-1",
    aggregateType: "evaluation",
    tenantId: "tenant-1",
    createdAt: 1,
    occurredAt: 1,
    type: EVALUATION_REPORTED_EVENT_TYPE,
    version: "2025-01-01",
    data: {
      evaluationId: "eval-1",
      evaluatorId: UPSTREAM,
      evaluatorType: "langevals/llm_boolean",
      status: "processed",
      ...data,
    },
  } as EvaluationProcessingEvent;
}

describe("a recorded result and the evaluations that run after it", () => {
  describe("when an online evaluation reads the evaluator's result", () => {
    /** @scenario "A recorded result says whether an online evaluation runs after its evaluator" */
    it("marks the reported event as having dependents, and not when none read it", async () => {
      const monitors = new Monitors();
      monitors.dependents = [dependent];
      expect((await recorded(monitors)).data).toMatchObject({ hasDependents: true });

      monitors.dependents = [];
      expect((await recorded(monitors)).data).toMatchObject({ hasDependents: false });
    });
  });

  describe("when the reported event says nothing runs after it", () => {
    /** @scenario "A result nothing runs after queues no dependent job" */
    it("is declined before a dependent job is queued", () => {
      expect(mayHaveDependents(reportedWith({ hasDependents: false }))).toBe(false);
      expect(mayHaveDependents(reportedWith({ hasDependents: true }))).toBe(true);
    });
  });

  describe("when the reported event is a backfill result", () => {
    /** @scenario "Backfill results start no dependent evaluation" */
    it("is declined even when something runs after its evaluator", () => {
      const backfill = reportedWith({ hasDependents: true, origin: "backfill" });

      expect(mayHaveDependents(backfill)).toBe(false);
    });
  });

  describe("when the reported event is an audit result", () => {
    /** @scenario "An audit result starts no dependent evaluation" */
    it("is declined even when something runs after its evaluator", () => {
      expect(mayHaveDependents(reportedWith({ hasDependents: true, origin: "audit" }))).toBe(false);
    });
  });

  describe("when the reported event carries no word on its dependents", () => {
    /** @scenario "A result that does not say whether anything runs after it is offered as before" */
    it("is offered to the dependent subscriber", () => {
      expect(mayHaveDependents(reportedWith({}))).toBe(true);
    });
  });

  describe("when the monitors cannot be read", () => {
    /** @scenario "Monitors that cannot be read leave the result offered to its dependents" */
    it("records the result without the mark, so the subscriber is still queued", async () => {
      const monitors = new Monitors();
      monitors.failing = true;

      const event = await recorded(monitors);

      expect(event.data).not.toHaveProperty("hasDependents");
      expect(mayHaveDependents(event)).toBe(true);
    });
  });

  describe("when the project's micro-batch is off", () => {
    /** @scenario "A project with the micro-batch off records results without reading its monitors" */
    it("reads no monitor and marks the result as having no dependents", async () => {
      const monitors = new Monitors();
      monitors.microbatch = "off";
      monitors.dependents = [dependent];

      const event = await recorded(monitors);

      expect(monitors.reads).toBe(0);
      expect(event.data).toMatchObject({ hasDependents: false });
      expect(mayHaveDependents(event)).toBe(false);
    });
  });

  describe("when the micro-batch flag cannot be read", () => {
    /** @scenario "A micro-batch flag that cannot be read leaves the result offered to its dependents" */
    it("records the result without the mark, so the subscriber is still queued", async () => {
      const monitors = new Monitors();
      monitors.microbatch = "unreadable";

      const event = await recorded(monitors);

      expect(event.data).not.toHaveProperty("hasDependents");
      expect(mayHaveDependents(event)).toBe(true);
    });
  });

  describe("when an evaluation starts reading the result after an earlier one was recorded", () => {
    /** @scenario "An evaluation that starts reading a result is offered the next result" */
    it("marks the next result as having dependents", async () => {
      const monitors = new Monitors();
      const earlier = await recorded(monitors);
      expect(mayHaveDependents(earlier)).toBe(false);

      monitors.dependents = [dependent];
      const next = await recorded(monitors);

      expect(next.data).toMatchObject({ hasDependents: true });
      expect(mayHaveDependents(next)).toBe(true);
    });
  });
});
