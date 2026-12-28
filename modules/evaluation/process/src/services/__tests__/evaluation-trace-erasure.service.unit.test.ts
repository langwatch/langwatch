/**
 * Evaluation's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1), over its memory
 * runs, in-memory object storage, its own lifecycle pipeline and an in-memory event log.
 * @see modules/trace/specs/trace-removal.feature
 */
import {
  EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
  EVALUATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  EVALUATION_TRACE_ROWS_ERASED_EVENT_TYPE,
  OFFLOADED_INPUTS_MARKER_KEY,
} from "@langwatch/evaluation-contract";
import { MemoryEventing } from "@langwatch/eventing/testing";
import { memoryObjectStorage } from "@langwatch/process-stores";
import type { ObjectStorage } from "@langwatch/process-stores/members";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MemoryEvaluationDailyCheckRepository } from "../../repositories/memory/memory.evaluation-daily-check.repository.ts";
import { MemoryEvaluationRunRepository } from "../../repositories/memory/memory.evaluation-run.repository.ts";
import { ObjectStorageEvaluationInputRepository } from "../../repositories/object-storage/object-storage.evaluation-input.repository.ts";
import { legacyEvaluationInputKey } from "../../rules/evaluation-input-object.rules.ts";
import { EvaluationLifecycleService } from "../evaluation-lifecycle.service.ts";
import { EvaluationTraceErasureService } from "../evaluation-trace-erasure.service.ts";

const LEGACY_SHA = "b".repeat(64);

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-1", "trace-2"],
  chunk: { index: 2, count: 3 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

const ALL = {
  runs: [
    "project-1/large",
    "project-1/legacy",
    "project-1/preview-only",
    "project-1/shares",
    "project-1/kept",
    "project-2/large",
  ],
  objects: ["project-1 large", "project-1 legacy", "project-1 shared", "project-2 large"],
};
const LEFT_AFTER_ERASURE = {
  runs: ["project-1/kept", "project-2/large"],
  objects: ["project-1 shared", "project-2 large"],
};

/** The runs while they refuse deletes, as an unreachable ClickHouse does. */
class FailingRuns extends MemoryEvaluationRunRepository {
  refuses = true;

  static override create(): FailingRuns {
    return new FailingRuns();
  }

  override async eraseTraces(input: { tenantId: string; traceIds: readonly string[] }) {
    if (this.refuses) throw new Error("ClickHouse refused the delete");
    await super.eraseTraces(input);
  }
}

async function evaluated({
  runs = MemoryEvaluationRunRepository.create(),
  objectStorage = memoryObjectStorage(),
}: { runs?: MemoryEvaluationRunRepository; objectStorage?: ObjectStorage } = {}) {
  const inputs = ObjectStorageEvaluationInputRepository.create({ objectStorage });
  const offload = (tenantId: string, text: string) =>
    inputs.store({ tenantId, retentionClass: "r90", bytes: new TextEncoder().encode(text) });
  const evaluate = ({
    tenantId = "project-1",
    evaluationId,
    traceId,
    marker,
  }: {
    tenantId?: string;
    evaluationId: string;
    traceId: string;
    marker: { key?: string; sha256?: string };
  }) =>
    runs.upsert({
      tenantId,
      data: {
        evaluationId,
        evaluatorId: "evaluator-1",
        evaluatorType: "langevals/exact_match",
        evaluatorName: "Exact match",
        traceId,
        isGuardrail: false,
        status: "processed",
        score: 1,
        passed: true,
        label: null,
        details: "personal data",
        inputs: { [OFFLOADED_INPUTS_MARKER_KEY]: marker },
        error: null,
        errorDetails: null,
        createdAt: 1,
        updatedAt: 2,
        LastEventOccurredAt: 2,
        archivedAt: null,
        scheduledAt: 1,
        startedAt: 1,
        completedAt: 2,
        costId: null,
      },
    });

  const large = await offload("project-1", "a large input");
  const shared = await offload("project-1", "an input both traces have");
  const otherProjects = await offload("project-2", "a large input");
  const legacyKey = legacyEvaluationInputKey({ tenantId: "project-1", sha256: LEGACY_SHA });
  const legacyBody = new TextEncoder().encode("an input of an older release");
  await objectStorage.write(
    { projectId: "project-1", key: legacyKey },
    (async function* () {
      yield legacyBody;
    })(),
    { contentType: "application/json", byteLength: legacyBody.byteLength },
  );

  await evaluate({ evaluationId: "large", traceId: "trace-1", marker: large });
  await evaluate({ evaluationId: "legacy", traceId: "trace-2", marker: { sha256: LEGACY_SHA } });
  await evaluate({ evaluationId: "preview-only", traceId: "trace-2", marker: {} });
  await evaluate({ evaluationId: "shares", traceId: "trace-1", marker: shared });
  await evaluate({ evaluationId: "kept", traceId: "trace-kept", marker: shared });
  await evaluate({
    tenantId: "project-2",
    evaluationId: "large",
    traceId: "trace-1",
    marker: otherProjects,
  });

  const eventing = MemoryEventing.create();
  const lifecycle = EvaluationLifecycleService.create();
  lifecycle.connect(eventing.runtime.register(lifecycle.pipeline).commands);
  const audits = MemoryEvaluationDailyCheckRepository.create();
  const service = EvaluationTraceErasureService.create({
    runs,
    inputs,
    audits,
    record: (fact) => lifecycle.traceRowsErased(fact),
    recordFailed: (fact) => lifecycle.traceRowsEraseFailed(fact),
  });

  const left = async () => {
    const objects = await Promise.all(
      [
        { name: "project-1 large", projectId: "project-1", key: large.key },
        { name: "project-1 legacy", projectId: "project-1", key: legacyKey },
        { name: "project-1 shared", projectId: "project-1", key: shared.key },
        { name: "project-2 large", projectId: "project-2", key: otherProjects.key },
      ].map(async ({ name, ...at }) => ((await objectStorage.exists(at)) ? [name] : [])),
    );
    return {
      runs: runs.findEveryRun().map(({ tenantId, run }) => `${tenantId}/${run.evaluationId}`),
      objects: objects.flat(),
    };
  };
  const facts = () =>
    eventing.eventsOf({
      tenantId: "project-1",
      aggregateType: EVALUATION_LIFECYCLE_AGGREGATE_TYPE,
      aggregateId: "request-1",
    });
  return { service, left, facts, audits };
}

const erasedFact = {
  type: EVALUATION_TRACE_ROWS_ERASED_EVENT_TYPE,
  data: {
    requestId: "request-1",
    organizationId: "org-1",
    projectId: "project-1",
    chunkIndex: 2,
    erasedTraceCount: 2,
  },
};

describe("EvaluationTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The background job erases the trace's rows from storage */
    it("leaves no run of them, nor an offloaded input only they name, then records the chunk", async () => {
      const { service, left, facts } = await evaluated();
      expect(await left()).toEqual(ALL);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    /** @scenario "Deleting a trace forever deletes what was judged again on it" */
    it("deletes what a stronger model answered on them, and keeps the other traces' answers", async () => {
      const { service, audits } = await evaluated();
      for (const [projectId, traceId] of [
        ["project-1", "trace-1"],
        ["project-1", "trace-kept"],
        ["project-2", "trace-1"],
      ] as const) {
        await audits.saveAuditResult({
          projectId,
          monitorId: "monitor-1",
          evaluationId: `${projectId}/${traceId}`,
          traceId,
          evaluatorVersion: 1,
          model: "openai/gpt-6.3-astra",
          day: "2026-12-26",
          agreement: "agrees",
          passed: true,
          label: null,
          error: null,
          costUsd: 0.01,
          createdAtMs: 1,
        });
      }

      await service.eraseMarkedTraces(delivery);

      expect(audits.results.map(({ evaluationId }) => evaluationId)).toEqual([
        "project-1/trace-kept",
        "project-2/trace-1",
      ]);
    });

    it("deletes the runs also while those answers cannot be deleted, and a retry finishes", async () => {
      const { service, left, facts, audits } = await evaluated();
      const remove = audits.deleteAuditResultsOfTraces.bind(audits);
      audits.deleteAuditResultsOfTraces = async () => {
        throw new Error("Postgres is down");
      };

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow("Postgres is down");
      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toEqual([]);

      audits.deleteAuditResultsOfTraces = remove;
      await service.eraseMarkedTraces(delivery);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("changes nothing and records no second fact when the chunk is delivered again", async () => {
      const { service, left, facts } = await evaluated();
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("erases nothing and records nothing", async () => {
      const { service, left, facts } = await evaluated();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, owners: ["analytics"] },
      });

      expect(await left()).toEqual(ALL);
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the object storage refuses to remove an offloaded input", () => {
    it("throws and keeps the runs, so a retry still finds the inputs to remove", async () => {
      const objectStorage: ObjectStorage = {
        ...memoryObjectStorage(),
        remove: () => Promise.reject(new Error("The bucket refused the delete")),
      };
      const { service, left, facts } = await evaluated({ objectStorage });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "The bucket refused the delete",
      );

      expect(await left()).toEqual(ALL);
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the delete fails before the last delivery", () => {
    it("throws and records nothing, and the retry finishes the chunk", async () => {
      const runs = FailingRuns.create();
      const { service, left, facts } = await evaluated({ runs });

      await expect(service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 3 })).rejects.toThrow(
        "ClickHouse refused the delete",
      );
      expect(await left()).toEqual({ ...LEFT_AFTER_ERASURE, runs: ALL.runs });
      expect(await facts()).toEqual([]);

      runs.refuses = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 4 });

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    /** @scenario An owner that keeps failing marks the request failed, naming the owner */
    it("records the chunk failed with the reason instead of throwing", async () => {
      const { service, facts } = await evaluated({ runs: FailingRuns.create() });

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await facts()).toMatchObject([
        {
          type: EVALUATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
          data: {
            requestId: "request-1",
            organizationId: "org-1",
            projectId: "project-1",
            chunkIndex: 2,
            traceIds: ["trace-1", "trace-2"],
            markedEventId: "event-1",
            reason: "ClickHouse refused the delete",
          },
        },
      ]);
    });
  });
});
