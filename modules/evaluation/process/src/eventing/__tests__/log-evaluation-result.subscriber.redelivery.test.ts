/**
 * The reported evaluation's id is hashed from the record, so a redelivery after the queue's
 * deduplication window still lands on the same evaluation.
 * @vitest-environment node
 * @see modules/evaluation/specs/otel-evaluation-result.feature
 */
import { describe, expect, it, vi } from "vitest";

import { LOG_EVALUATION_RESULT_DEDUP_TTL_MS } from "../log-evaluation-result.subscriber.ts";
import { installedEvaluation, resultLogRecord } from "./otel-evaluation-result.fixtures.ts";
import { OCCURRED_AT } from "./trace-span-event.fixtures.ts";

describe("given a gen_ai.evaluation.result log record", () => {
  describe("when it is delivered again after the deduplication window", () => {
    /** @scenario "The same log record delivered twice is one evaluation" */
    it("stores one evaluation, the same after both deliveries", async () => {
      const evaluation = await installedEvaluation();

      await evaluation.hearLog(resultLogRecord());
      const [first] = await evaluation.runs();
      vi.setSystemTime(new Date(OCCURRED_AT + 2 * LOG_EVALUATION_RESULT_DEDUP_TTL_MS));
      await evaluation.hearLog(resultLogRecord());

      expect(await evaluation.runs()).toMatchObject([
        { evaluationId: first?.evaluationId, evaluatorName: "studio.probe", score: 0.5 },
      ]);
    });
  });
});
