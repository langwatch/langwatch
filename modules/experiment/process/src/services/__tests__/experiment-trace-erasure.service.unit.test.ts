/**
 * Experiment's reaction to trace's marked chunk (ADR-217 §12, §13; ARCHITECTURE §9.1), over its
 * memory rows, the run pipeline's own folds and result rows, and an in-memory event log.
 * @see modules/trace/specs/trace-removal.feature
 */
import { createTenantId, defineAggregate, definePipeline } from "@langwatch/eventing";
import { MemoryEventing, peerSubscriberOf } from "@langwatch/eventing/testing";
import {
  EXPERIMENT_TRACE_ERASURE_AGGREGATE_TYPE,
  EXPERIMENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  EXPERIMENT_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/experiment-contract";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  TRACE_ERASURE_OWNER_DELAY_MS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  evaluatorResultEventSchema,
  experimentRunStartedEventSchema,
  targetResultEventSchema,
  workflowEvaluationRequestedEventSchema,
} from "../../eventing/experiment-run-events.process.ts";
import { ExperimentRunPlanFoldProjection } from "../../eventing/experiment-run-plan.projection.ts";
import { ExperimentRunPlanStore } from "../../eventing/experiment-run-plan.store.ts";
import { ExperimentRunProgressFoldProjection } from "../../eventing/experiment-run-progress.projection.ts";
import { ExperimentRunProgressStore } from "../../eventing/experiment-run-progress.store.ts";
import { ExperimentRunResultStorageMapProjection } from "../../eventing/experiment-run-result-storage.projection.ts";
import { ExperimentRunStateFoldProjection } from "../../eventing/experiment-run-state.projection.ts";
import { ExperimentRunStateStore } from "../../eventing/experiment-run-state.store.ts";
import type { ExperimentRunProgressState } from "../../repositories/experiment-run-fold.repository.ts";
import { MemoryExperimentResultFeedbackRepository } from "../../repositories/memory/memory.experiment-result-feedback.repository.ts";
import { MemoryExperimentRunFoldRepository } from "../../repositories/memory/memory.experiment-run-fold.repository.ts";
import { MemoryExperimentRunStateRepository } from "../../repositories/memory/memory.experiment-run-state.repository.ts";
import { MemoryExperimentRunRepository } from "../../repositories/memory/memory.experiment-run.repository.ts";
import { MemoryExperimentWorkflowVersionRepository } from "../../repositories/memory/memory.experiment.repositories.ts";
import { EXPERIMENT_RUN_EVENT_TYPES } from "../../rules/experiment-run-event-types.rules.ts";
import { makeExperimentRunKey } from "../../rules/experiment-run-key.rules.ts";
import { ExperimentTraceErasureService } from "../experiment-trace-erasure.service.ts";

const RUN_AT = Date.UTC(2026, 9, 1);

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 0, count: 1 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

const runEventSchema = z.union([
  experimentRunStartedEventSchema,
  targetResultEventSchema,
  evaluatorResultEventSchema,
  workflowEvaluationRequestedEventSchema,
]);

/** One run's events, named by their ids: each target answers a row under one trace, at one cost. */
function runOf({ projectId, experimentId }: { projectId: string; experimentId: string }) {
  const event = ({ id, type, data }: { id: string; type: string; data: object }) =>
    runEventSchema.parse({
      id: `${projectId}/${experimentId}/${id}`,
      aggregateId: makeExperimentRunKey(experimentId, "run"),
      aggregateType: "experiment_run",
      tenantId: createTenantId(projectId),
      type,
      version: "2026-12-02",
      createdAt: RUN_AT,
      occurredAt: RUN_AT,
      data: { runId: "run", experimentId, ...data },
    });
  const result = (id: string, data: { index: number; targetId: string; traceId: string }) =>
    event({
      id,
      type: EXPERIMENT_RUN_EVENT_TYPES.TARGET_RESULT,
      data: { ...data, entry: {}, predicted: { output: `output of ${data.traceId}` }, cost: 1 },
    });
  const verdict = (id: string, data: { index: number; targetId: string; inputs: object }) =>
    event({
      id,
      type: EXPERIMENT_RUN_EVENT_TYPES.EVALUATOR_RESULT,
      data: { ...data, evaluatorId: "judge", status: "processed", score: 1 },
    });
  return { event, result, verdict };
}

const exp = runOf({ projectId: "project-1", experimentId: "exp" });
const otherProjects = runOf({ projectId: "project-2", experimentId: "exp" });
const loose = runOf({ projectId: "project-1", experimentId: "" });
const compared = (output: string) => ({ candidates: [{ id: "A", output }] });

/** "own" and "comparison" judge the erased trace's output; a comparison has its own target. */
const RUN_OF_EXPERIMENT = [
  exp.event({
    id: "started",
    type: EXPERIMENT_RUN_EVENT_TYPES.STARTED,
    data: { total: 3, targets: [] },
  }),
  exp.result("result", { index: 3, targetId: "a", traceId: "trace-erased" }),
  exp.result("result-of-b", { index: 3, targetId: "b", traceId: "trace-of-b" }),
  exp.result("result-of-row-4", { index: 4, targetId: "a", traceId: "trace-of-row-4" }),
  exp.verdict("own", { index: 3, targetId: "a", inputs: { output: "secret" } }),
  exp.verdict("other-target", { index: 3, targetId: "b", inputs: { output: "fine" } }),
  exp.verdict("other-row", { index: 4, targetId: "a", inputs: { output: "fine" } }),
  exp.verdict("comparison", { index: 3, targetId: "comparison", inputs: compared("secret") }),
  exp.verdict("other-comparison", { index: 4, targetId: "comparison", inputs: compared("fine") }),
];
const RUN_OF_OTHER_PROJECT = [
  otherProjects.result("result", { index: 3, targetId: "a", traceId: "trace-erased" }),
];
/** A workflow evaluation recorded without an experiment: it is stored as progress, not rows. */
const RUN_WITHOUT_EXPERIMENT = [
  loose.event({
    id: "requested",
    type: EXPERIMENT_RUN_EVENT_TYPES.WORKFLOW_EVALUATION_REQUESTED,
    data: {
      experimentSlug: "",
      projectSlug: "project",
      workflowId: "workflow-1",
      workflowVersionId: "version-1",
      total: 2,
    },
  }),
  loose.result("result", { index: 0, targetId: "a", traceId: "trace-erased" }),
  loose.result("result-of-row-1", { index: 1, targetId: "a", traceId: "trace-of-row-1" }),
  loose.verdict("own", { index: 0, targetId: "a", inputs: { output: "secret" } }),
];

const ALL = {
  events: [...RUN_OF_EXPERIMENT, ...RUN_OF_OTHER_PROJECT, ...RUN_WITHOUT_EXPERIMENT]
    .map(({ id }) => id)
    .toSorted(),
  rows: [
    "project-1 row 3 a target",
    "project-1 row 3 b target",
    "project-1 row 4 a target",
    "project-1 row 3 a evaluator",
    "project-1 row 3 b evaluator",
    "project-1 row 4 a evaluator",
    "project-1 row 3 comparison evaluator",
    "project-1 row 4 comparison evaluator",
    "project-2 row 3 a target",
  ],
  totals: { cost: 3, scores: 5 },
  looseOutputs: ["output of trace-erased", "output of trace-of-row-1"],
};
const LEFT_AFTER_ERASURE = {
  events: [
    "project-1/exp/started",
    "project-1/exp/result-of-b",
    "project-1/exp/result-of-row-4",
    "project-1/exp/other-target",
    "project-1/exp/other-row",
    "project-1/exp/other-comparison",
    "project-2/exp/result",
    "project-1//requested",
    "project-1//result-of-row-1",
  ].toSorted(),
  rows: [
    "project-1 row 3 b target",
    "project-1 row 4 a target",
    "project-1 row 3 b evaluator",
    "project-1 row 4 a evaluator",
    "project-1 row 4 comparison evaluator",
    "project-2 row 3 a target",
  ],
  totals: { cost: 2, scores: 3 },
  looseOutputs: ["output of trace-of-row-1"],
};

const workflowVersions = MemoryExperimentWorkflowVersionRepository.create();

/** The rows while they refuse to delete a trace's, as an unreachable ClickHouse does. */
class FailingRuns extends MemoryExperimentRunRepository {
  refuses = true;

  static override create(): FailingRuns {
    return new FailingRuns(workflowVersions);
  }

  override async eraseTraces(input: { tenantId: string; traceIds: readonly string[] }) {
    if (this.refuses) throw new Error("ClickHouse refused the delete");
    await super.eraseTraces(input);
  }
}

const REDIS_REFUSED = "redis_refused_write";

/** The run folds while they refuse writes, as an unreachable Redis does. */
class FailingFolds extends MemoryExperimentRunFoldRepository {
  refuses = false;

  static override create(): FailingFolds {
    return new FailingFolds();
  }

  override async writeProgress(input: { state: ExperimentRunProgressState }) {
    if (this.refuses) {
      throw Object.assign(new Error("Redis refused the write"), { code: REDIS_REFUSED });
    }
    await super.writeProgress(input);
  }
}

/** The runs folded and stored by the run pipeline, and the erasure over the same log and rows. */
async function ran({
  rows = MemoryExperimentRunRepository.create({ workflowVersions }),
  folds = MemoryExperimentRunFoldRepository.create(),
  feedback = MemoryExperimentResultFeedbackRepository.create(),
}: {
  rows?: MemoryExperimentRunRepository;
  folds?: MemoryExperimentRunFoldRepository;
  feedback?: MemoryExperimentResultFeedbackRepository;
} = {}) {
  const eventing = MemoryEventing.create();
  const states = MemoryExperimentRunStateRepository.create();
  const processing = definePipeline({
    name: "experiment_run_processing",
    aggregate: defineAggregate({ type: "experiment_run" }),
  })
    .withEvents([
      experimentRunStartedEventSchema,
      targetResultEventSchema,
      evaluatorResultEventSchema,
      workflowEvaluationRequestedEventSchema,
    ])
    .withClickHouseFoldProjection(
      ExperimentRunStateFoldProjection.create({
        store: ExperimentRunStateStore.create({ repository: states }),
      }),
    )
    .withClickHouseFoldProjection(
      ExperimentRunPlanFoldProjection.create({
        store: ExperimentRunPlanStore.create({ repository: folds }),
      }),
    )
    .withClickHouseFoldProjection(
      ExperimentRunProgressFoldProjection.create({
        store: ExperimentRunProgressStore.create({ repository: folds }),
      }),
    )
    .withClickHouseMapProjection(
      ExperimentRunResultStorageMapProjection.create({ store: rows.itemStore() }),
    )
    .build();
  const pipeline = eventing.runtime.register(processing);
  const service = ExperimentTraceErasureService.create({
    rows,
    feedback,
    retention: { resolve: () => Promise.resolve(null) },
  });
  const runEvents = eventing.ownEventStore(processing.metadata);
  service.bindRunEvents(runEvents);
  service.bindErasureEvents(eventing.ownEventStore(service.pipeline.metadata));
  service.connect(eventing.runtime.register(service.pipeline).commands);

  // One at a time: the in-memory queue does not order one aggregate's jobs.
  const streams = [RUN_OF_EXPERIMENT, RUN_OF_OTHER_PROJECT, RUN_WITHOUT_EXPERIMENT];
  for (const event of streams.flat()) {
    await pipeline.service.storeEvents([event], { tenantId: event.tenantId });
  }

  const left = async () => {
    const events = await Promise.all(
      [
        { tenantId: "project-1", aggregateId: "exp:run" },
        { tenantId: "project-2", aggregateId: "exp:run" },
        { tenantId: "project-1", aggregateId: "run" },
      ].map((stream) => eventing.eventsOf({ ...stream, aggregateType: "experiment_run" })),
    );
    const run = await states.findProjection("exp:run", { tenantId: createTenantId("project-1") });
    const { TotalCost: cost, ScoreCount: scores } = z
      .object({ TotalCost: z.number().nullable(), ScoreCount: z.number() })
      .parse(run?.data);
    const progress = await folds.readRunProgress({ runId: "run" });
    return {
      events: events
        .flat()
        .map(({ id }) => id)
        .toSorted(),
      rows: rows
        .findEveryItem()
        .map((row) => `${row.TenantId} row ${row.RowIndex} ${row.TargetId} ${row.ResultType}`),
      totals: { cost, scores },
      looseOutputs:
        progress.kind === "folded"
          ? Object.values(progress.state.targetOutputs).map(({ output }) => output)
          : [],
    };
  };
  const erasureEvents = () =>
    eventing.eventsOf({
      tenantId: "project-1",
      aggregateType: EXPERIMENT_TRACE_ERASURE_AGGREGATE_TYPE,
      aggregateId: "request-1",
    });
  return { service, runEvents, left, erasureEvents };
}

const foundFact = {
  type: "lw.experiment.trace_runs_found",
  data: {
    requestId: "request-1",
    projectId: "project-1",
    chunkIndex: 0,
    runKeys: ["exp:run", "run"],
    verdicts: [
      { runKey: "exp:run", eventIds: ["project-1/exp/comparison", "project-1/exp/own"] },
      { runKey: "run", eventIds: ["project-1//own"] },
    ],
  },
};
const erasedFact = {
  type: EXPERIMENT_TRACE_ROWS_ERASED_EVENT_TYPE,
  data: {
    requestId: "request-1",
    organizationId: "org-1",
    projectId: "project-1",
    chunkIndex: 0,
    erasedTraceCount: 1,
  },
};

describe("ExperimentTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The background job erases the trace's rows from storage */
    /** @scenario The erasure job erases a run's results of the traces and the verdicts on them */
    it("erases their results and the verdicts on them, folds the runs again, then records the chunk", async () => {
      const { service, left, erasureEvents } = await ran();
      expect(await left()).toEqual(ALL);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await erasureEvents()).toMatchObject([foundFact, erasedFact]);
    });

    /** @scenario Erasing a trace deletes the verdicts given on it */
    it("deletes the verdicts given on the erased traces and keeps the others", async () => {
      const feedback = MemoryExperimentResultFeedbackRepository.create();
      const verdictOn = (traceId: string) => ({
        id: `fb-${traceId}`,
        projectId: "project-1",
        experimentId: "exp",
        resultKey: `key-${traceId}`,
        runId: "run",
        rowIndex: 3,
        targetId: "a",
        traceId,
        userId: "user-1",
        verdict: "up" as const,
        comment: null,
      });
      await feedback.upsert(verdictOn("trace-erased"));
      await feedback.upsert(verdictOn("trace-of-b"));
      const { service } = await ran({ feedback });

      await service.eraseMarkedTraces(delivery);

      expect(feedback.findEvery().map((row) => row.id)).toEqual(["fb-trace-of-b"]);
    });

    /** @scenario A verdict written while its trace is erased does not survive the erasure */
    it("deletes a verdict that was written between its sweep and the removal of the rows", async () => {
      const feedback = MemoryExperimentResultFeedbackRepository.create();
      const racing = {
        id: "fb-late",
        projectId: "project-1",
        experimentId: "exp",
        resultKey: "key-late",
        runId: "run",
        rowIndex: 3,
        targetId: "a",
        traceId: "trace-erased",
        userId: "user-1",
        verdict: "up" as const,
        comment: "quotes the output",
      };
      const sweep = feedback.deleteOfTraces.bind(feedback);
      let sweeps = 0;
      feedback.deleteOfTraces = async (input) => {
        await sweep(input);
        // A rating that read its cell before the erasure lands after the first sweep.
        if ((sweeps += 1) === 1) await feedback.upsert(racing);
      };
      const { service } = await ran({ feedback });

      await service.eraseMarkedTraces(delivery);

      expect(feedback.findEvery()).toEqual([]);
    });

    it("changes nothing and records no second fact when the chunk is delivered again", async () => {
      const { service, left, erasureEvents } = await ran();
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await erasureEvents()).toMatchObject([foundFact, erasedFact]);
    });

    /** @scenario The erasure job erases the results of a run recorded without an experiment */
    it("finds a run without rows in the event log, received from the chunk's own time floor", async () => {
      const before = await ran();
      const from = await ran();

      await before.service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, tracesFromMs: RUN_AT + 1 },
      });
      await from.service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, tracesFromMs: RUN_AT },
      });

      expect((await before.left()).looseOutputs).toEqual(ALL.looseOutputs);
      expect(await from.left()).toEqual(LEFT_AFTER_ERASURE);
    });
  });

  describe("when an attempt erased a run's events but could not rebuild the run", () => {
    /** @scenario A retry still rebuilds a run whose events naming the traces are already erased */
    it("rebuilds it on the retry from the runs the attempt recorded, recording none again", async () => {
      const folds = FailingFolds.create();
      const { service, left, erasureEvents } = await ran({ folds });
      folds.refuses = true;

      await expect(service.eraseMarkedTraces(delivery)).rejects.toMatchObject({
        code: REDIS_REFUSED,
      });
      const { events, looseOutputs } = await left();
      expect(events).toEqual(LEFT_AFTER_ERASURE.events);
      expect(looseOutputs).toEqual([]);
      expect(await erasureEvents()).toMatchObject([foundFact]);

      folds.refuses = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await erasureEvents()).toMatchObject([foundFact, erasedFact]);
    });
  });

  describe("when the log still answers the erased events after their delete", () => {
    /** @scenario A rebuilt run or session holds nothing of the erased traces while a replica is behind */
    it("folds the runs again without the results and the verdicts on them", async () => {
      const { service, runEvents, left } = await ran();
      vi.spyOn(runEvents, "erase").mockResolvedValue(undefined);

      await service.eraseMarkedTraces(delivery);

      const { events, totals, looseOutputs } = await left();
      expect(events).toEqual(ALL.events);
      expect({ totals, looseOutputs }).toEqual({
        totals: LEFT_AFTER_ERASURE.totals,
        looseOutputs: LEFT_AFTER_ERASURE.looseOutputs,
      });
    });

    /** @scenario A retry leaves out the verdicts an earlier attempt found, though its read finds none */
    it("folds the verdicts an earlier attempt found in no run, though a retry's read finds none", async () => {
      const folds = FailingFolds.create();
      const { service, runEvents, left, erasureEvents } = await ran({ folds });
      vi.spyOn(runEvents, "erase").mockResolvedValue(undefined);
      folds.refuses = true;
      await expect(service.eraseMarkedTraces(delivery)).rejects.toMatchObject({
        code: REDIS_REFUSED,
      });
      folds.refuses = false;
      vi.spyOn(runEvents, "read").mockResolvedValue([]);

      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      const { totals, looseOutputs } = await left();
      expect({ totals, looseOutputs }).toEqual({
        totals: LEFT_AFTER_ERASURE.totals,
        looseOutputs: LEFT_AFTER_ERASURE.looseOutputs,
      });
      expect(await erasureEvents()).toMatchObject([foundFact, erasedFact]);
    });
  });

  describe("when the process holds no event store that erases", () => {
    it("throws and keeps the rows rather than recording erased", async () => {
      const { service, left, erasureEvents } = await ran();
      service.bindRunEvents(undefined);

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(/event store that erases/);

      expect(await left()).toEqual(ALL);
      expect(await erasureEvents()).toEqual([]);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("erases nothing and records nothing", async () => {
      const { service, left, erasureEvents } = await ran();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, owners: ["someone-else"] },
      });

      expect(await left()).toEqual(ALL);
      expect(await erasureEvents()).toEqual([]);
    });
  });

  describe("when the delete fails with retries left", () => {
    it("throws without recording erased, and the retry finishes the chunk", async () => {
      const rows = FailingRuns.create();
      const { service, left, erasureEvents } = await ran({ rows });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "ClickHouse refused the delete",
      );
      expect(await erasureEvents()).toMatchObject([foundFact]);

      rows.refuses = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await erasureEvents()).toMatchObject([foundFact, erasedFact]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason", async () => {
      const { service, erasureEvents } = await ran({ rows: FailingRuns.create() });

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await erasureEvents()).toMatchObject([
        foundFact,
        {
          type: EXPERIMENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
          data: {
            requestId: "request-1",
            organizationId: "org-1",
            projectId: "project-1",
            chunkIndex: 0,
            traceIds: ["trace-erased"],
            markedEventId: "event-1",
            reason: "ClickHouse refused the delete",
          },
        },
      ]);
    });
  });

  describe("when trace's marked chunk is scheduled", () => {
    /** @scenario The erasure starts only once every process knows of it */
    it("runs 60 seconds later, when every process knows of the mark", async () => {
      const {
        service: { pipeline },
      } = await ran();

      expect(peerSubscriberOf({ pipeline, name: "eraseTraceRows" }).options?.delay).toBe(
        TRACE_ERASURE_OWNER_DELAY_MS,
      );
    });
  });
});
