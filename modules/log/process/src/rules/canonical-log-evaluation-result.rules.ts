/** Which `gen_ai.evaluation.result` records of one request are reported again further on in it. */
import type { CanonicalLogRecord, LogPreparation } from "@langwatch/log-contract";
import { z } from "zod";

import { validTraceId } from "./canonical-log-correlation.rules.ts";

const EVALUATION_RESULT_EVENT_NAME = "gen_ai.evaluation.result";

/** What makes the record a result, and the id its sender gave the evaluation. */
const evaluationResultSchema = z.object({
  "gen_ai.evaluation.name": z.string().trim().min(1),
  "langwatch.evaluation.id": z.string().refine((id) => id.trim() !== ""),
});

/** The evaluation a record is a result of, when its sender named one. */
function evaluationIdsOf(record: CanonicalLogRecord): string[] {
  if (record.eventName !== EVALUATION_RESULT_EVENT_NAME) return [];
  if (!validTraceId(record.wireTraceId)) return [];
  const result = evaluationResultSchema.safeParse(JSON.parse(record.attributesFlatJson));
  return result.success ? [result.data["langwatch.evaluation.id"]] : [];
}

/**
 * The records of one request share one accepted time, so nothing after it can tell the order of
 * two results of one evaluation. The last one counts, and each one before it says so.
 */
export function withReportedAgainMarked(
  accepted: LogPreparation["accepted"],
): LogPreparation["accepted"] {
  const reportedLater = new Set<string>();

  return accepted
    .toReversed()
    .map((prepared) => {
      const evaluationIds = evaluationIdsOf(prepared.record);
      const isReportedAgain = evaluationIds.some((id) => reportedLater.has(id));
      for (const id of evaluationIds) reportedLater.add(id);
      if (!isReportedAgain) return prepared;
      return { ...prepared, record: { ...prepared.record, isReportedAgainInRequest: true } };
    })
    .toReversed();
}
