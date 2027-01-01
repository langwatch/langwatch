/**
 * The evaluation's real guardrail check and execution over the evaluators a peer's suite saved,
 * with a judge that always says the same, for a check the upgrade moves to a judge.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";

import { EvaluationGuardrailCheckService } from "../../features/execution/services/evaluation-guardrail-check.service.ts";
import { EvaluationVerdictRunService } from "../../features/execution/services/evaluation-verdict-run.service.ts";
import { setup } from "./moved-judge-runs.fixtures.ts";

/** `checkGuardrail` as the evaluation answers it, and what each model call was sent. */
export function movedGuardrailCheckOver({
  evaluators,
  isEditorOn,
  judgeSaysYes,
}: {
  evaluators: EvaluatorApi;
  /** release_online_evaluations_editor, read at each call. */
  isEditorOn: () => boolean;
  judgeSaysYes: boolean;
}): Pick<EvaluationApi, "checkGuardrail"> & { asked: readonly string[] } {
  const { service, sent } = setup({ evaluators, isEditorOn, judgeSaysYes, isSaas: false });
  const checks = EvaluationGuardrailCheckService.create({
    runner: EvaluationVerdictRunService.create({ execution: service }),
    ledger: { recordCost: async ({ id }) => ({ id }) },
  });
  return { checkGuardrail: (input) => checks.check(input), asked: sent };
}
