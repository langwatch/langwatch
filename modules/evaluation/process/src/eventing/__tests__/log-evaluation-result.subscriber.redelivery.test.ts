/**
 * The reported evaluation's id is hashed from the record, so a redelivery after the queue's
 * deduplication window still lands on the same evaluation.
 * @vitest-environment node
 * @see modules/evaluation/specs/otel-evaluation-result.feature
 */
import type { ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createLogEvaluationResultReport,
  LOG_EVALUATION_RESULT_DEDUP_TTL_MS,
} from "../log-evaluation-result.subscriber.ts";
import { OCCURRED_AT, TENANT_ID } from "./trace-span-event.fixtures.ts";

const RECORD = {
  recordId: "a".repeat(64),
  eventName: "gen_ai.evaluation.result",
  wireTraceId: "aaaa0000000000000000000000000001",
  wireSpanId: "bbbb000000000001",
  attributesFlatJson: JSON.stringify({
    "gen_ai.evaluation.name": "studio.probe",
    "gen_ai.evaluation.score.value": "0.5",
  }),
  acceptedAt: OCCURRED_AT,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(OCCURRED_AT));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("given a gen_ai.evaluation.result log record", () => {
  describe("when it is delivered again after the deduplication window", () => {
    /** @scenario "The same log record delivered twice is one evaluation" */
    it("reports the identical evaluation both times", async () => {
      const reported: ReportEvaluationCommandData[] = [];
      const report = createLogEvaluationResultReport({
        reportEvaluation: async (data) => {
          reported.push(data);
        },
        deriveEvaluatorId: (name) => `customeval_${name}`,
      });

      await report({ tenantId: TENANT_ID, record: RECORD });
      vi.setSystemTime(new Date(OCCURRED_AT + LOG_EVALUATION_RESULT_DEDUP_TTL_MS + 1));
      await report({ tenantId: TENANT_ID, record: RECORD });

      expect(reported).toHaveLength(2);
      expect(reported[1]).toEqual(reported[0]);
    });
  });
});
