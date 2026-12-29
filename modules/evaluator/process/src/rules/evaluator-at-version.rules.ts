import { evaluatorSchema, type Evaluator } from "@langwatch/evaluator-contract";

import type { EvaluatorVersionRecord } from "../repositories/evaluator.repository.ts";

/** The evaluator as one of its versions holds it. */
export function evaluatorAtVersion({
  evaluator,
  row,
}: {
  evaluator: Evaluator;
  row: EvaluatorVersionRecord;
}): Evaluator {
  return evaluatorSchema.parse({
    ...evaluator,
    name: row.name,
    type: row.type,
    config: row.config,
    engine: row.engine,
    workflowId: row.workflowId,
    workflowVersionId: row.workflowVersionId,
    version: row.version,
  });
}
