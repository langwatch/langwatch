/**
 * Instant Eval's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1), over its memory
 * judgments and results and an in-memory event log.
 * @see modules/trace/specs/trace-removal.feature
 */
import { MemoryEventing, peerSubscriberOf } from "@langwatch/eventing/testing";
import {
  INSTANT_EVAL_TRACE_ERASURE_AGGREGATE_TYPE,
  INSTANT_EVAL_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  INSTANT_EVAL_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/instant-eval-contract";
import { Temporal } from "@langwatch/time";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  TRACE_ERASURE_OWNER_DELAY_MS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MemoryEvalResultsRepository } from "../../repositories/memory/memory.eval-results.repository.ts";
import { MemoryInstantEvalJudgmentsRepository } from "../../repositories/memory/memory.instant-eval-judgments.repository.ts";
import { InstantEvalTraceErasureService } from "../instant-eval-trace-erasure.service.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 0, count: 1 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

const SEEDED = [
  { projectId: "project-1", traceId: "trace-erased" },
  { projectId: "project-1", traceId: "trace-kept" },
  { projectId: "project-2", traceId: "trace-erased" },
] as const;
const EVERY = ["project-1/trace-erased", "project-1/trace-kept", "project-2/trace-erased"];
const OTHERS = ["project-1/trace-kept", "project-2/trace-erased"];
const ALL = { judgments: EVERY, results: EVERY };
const LEFT_AFTER_ERASURE = { judgments: OTHERS, results: OTHERS };
const JUDGED_AT = Date.UTC(2026, 9, 1);

/** The results while they refuse deletes, as an unreachable ClickHouse does. */
class FailingResults extends MemoryEvalResultsRepository {
  refuses = true;

  static override create(): FailingResults {
    return new FailingResults();
  }

  override async eraseTraces(input: { tenantId: string; traceIds: readonly string[] }) {
    if (this.refuses) throw new Error("ClickHouse refused the delete");
    await super.eraseTraces(input);
  }
}

async function seeded({
  results = MemoryEvalResultsRepository.create(),
}: { results?: MemoryEvalResultsRepository } = {}) {
  const judgments = MemoryInstantEvalJudgmentsRepository.create();
  const judged = {
    SpanId: "",
    Kind: "boolean",
    Status: "judged",
    Score: null,
    Label: "",
    Probability: 0.9,
    Probabilities: "",
    Error: "",
    OccurredAt: JUDGED_AT,
    UpdatedAt: JUDGED_AT,
  } as const;
  for (const { projectId, traceId } of SEEDED) {
    await judgments.insert([
      {
        ...judged,
        TenantId: projectId,
        TraceId: traceId,
        RunId: "run-1",
        QuestionId: "question-1",
        ThreadId: "",
        Passed: 1,
        CreatedAt: JUDGED_AT,
      },
    ]);
    await results.insert([
      {
        ...judged,
        TenantId: projectId,
        TraceId: traceId,
        QuestionHash: "question-hash",
        Question: "Did the agent refuse?",
        JudgeModel: "judge-1",
        InputHash: "input-hash",
        JudgedColumn: "input",
        KeyVersion: 1,
        Source: "run",
        SourceId: "run-1",
        JudgedAt: JUDGED_AT,
        _retention_days: 30,
      },
    ]);
  }

  const eventing = MemoryEventing.create();
  const service = InstantEvalTraceErasureService.create({ judgments, results });
  service.connect(eventing.runtime.register(service.pipeline).commands);

  const judgmentsOf = async (projectId: string) => {
    const page = await judgments.getPage({
      projectId,
      runId: "run-1",
      writtenFrom: Temporal.Instant.fromEpochMilliseconds(JUDGED_AT),
      writtenUntil: Temporal.Instant.fromEpochMilliseconds(JUDGED_AT),
      limit: 10,
    });
    return page.judgments.map(({ traceId }) => `${projectId}/${traceId}`);
  };
  const left = async () => ({
    judgments: [...(await judgmentsOf("project-1")), ...(await judgmentsOf("project-2"))],
    results: results.findAll().map((row) => `${row.TenantId}/${row.TraceId}`),
  });
  const facts = () =>
    eventing.eventsOf({
      tenantId: "project-1",
      aggregateType: INSTANT_EVAL_TRACE_ERASURE_AGGREGATE_TYPE,
      aggregateId: "request-1",
    });
  return { service, left, facts };
}

const erasedFact = {
  type: INSTANT_EVAL_TRACE_ROWS_ERASED_EVENT_TYPE,
  data: {
    requestId: "request-1",
    organizationId: "org-1",
    projectId: "project-1",
    chunkIndex: 0,
    erasedTraceCount: 1,
  },
};

describe("InstantEvalTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The background job erases the trace's rows from storage */
    it("leaves no judgment or result of them, keeps every other, and records the chunk", async () => {
      const { service, left, facts } = await seeded();
      expect(await left()).toEqual(ALL);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("changes nothing and records no second fact when the chunk is delivered again", async () => {
      const { service, left, facts } = await seeded();
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("erases nothing and records nothing", async () => {
      const { service, left, facts } = await seeded();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, owners: ["trace"] },
      });

      expect(await left()).toEqual(ALL);
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the delete fails with retries left", () => {
    it("throws and records nothing, and the retry finishes the chunk", async () => {
      const results = FailingResults.create();
      const { service, left, facts } = await seeded({ results });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "ClickHouse refused the delete",
      );
      expect(await left()).toEqual({ judgments: OTHERS, results: EVERY });
      expect(await facts()).toEqual([]);

      results.refuses = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason instead of throwing", async () => {
      const { service, facts } = await seeded({ results: FailingResults.create() });

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await facts()).toMatchObject([
        {
          type: INSTANT_EVAL_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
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
      } = await seeded();

      expect(peerSubscriberOf({ pipeline, name: "eraseTraceRows" }).options?.delay).toBe(
        TRACE_ERASURE_OWNER_DELAY_MS,
      );
    });
  });
});
