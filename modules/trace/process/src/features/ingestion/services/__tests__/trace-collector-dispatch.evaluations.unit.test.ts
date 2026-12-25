/**
 * @see modules/trace/specs/trace-collector-evaluations.feature
 */
import { createTenantId } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { RecordCollectorEvaluationCommand } from "../../eventing/trace-collector-evaluations.commands.ts";
import type { RecordCollectorEvaluationCommandData } from "../../eventing/trace-collector-evaluations.events.ts";
import { TraceCollectorDispatchService } from "../trace-collector-dispatch.service.ts";
import { TraceCollectorEvaluationsService } from "../trace-collector-evaluations.service.ts";

/** What one body's evaluations are recorded as, through the service the collector door uses. */
async function recordedFrom(
  evaluations: { evaluation_id: string; name: string; passed: boolean }[],
): Promise<RecordCollectorEvaluationCommandData[]> {
  const recorded: RecordCollectorEvaluationCommandData[] = [];
  const collectorEvaluations = TraceCollectorEvaluationsService.create({ role: "api" });
  collectorEvaluations.connect({
    recordCollectorEvaluation: {
      send: async (data: RecordCollectorEvaluationCommandData) => {
        recorded.push(data);
      },
    },
  });
  await TraceCollectorDispatchService.create({
    ingestSpan: async () => ({ status: "collected" }),
    reportEvaluation: (evaluation) => collectorEvaluations.record(evaluation),
    deriveEvaluatorId: (name) => name,
  }).ingest({
    projectId: "project-1",
    traceId: "trace-1",
    spans: [],
    metadata: { reservedTraceMetadata: {}, customMetadata: {} },
    expectedOutput: null,
    evaluations,
  });
  return recorded;
}

describe("given a collector body that reports one evaluation twice", () => {
  describe("when the body is dispatched", () => {
    /** @scenario "Two reports of one evaluation in one collector body are two facts" */
    it("records both, the second a millisecond later and under a key of its own", async () => {
      const recorded = await recordedFrom([
        { evaluation_id: "eval-1", name: "Tone", passed: false },
        { evaluation_id: "eval-2", name: "Length", passed: true },
        { evaluation_id: "eval-1", name: "Tone", passed: true },
      ]);

      const sentAt = recorded[0]!.occurredAt;
      expect(
        recorded.map(({ evaluationId, passed, occurredAt }) => [evaluationId, passed, occurredAt]),
      ).toEqual([
        ["eval-1", false, sentAt],
        ["eval-2", true, sentAt],
        ["eval-1", true, sentAt + 1],
      ]);
      const keys = recorded.flatMap((data) =>
        new RecordCollectorEvaluationCommand()
          .handle({
            tenantId: createTenantId(data.tenantId),
            aggregateId: data.traceId,
            type: RecordCollectorEvaluationCommand.schema.type,
            data,
          })
          .map(({ idempotencyKey }) => idempotencyKey),
      );
      expect(new Set(keys).size).toBe(3);
    });
  });
});
