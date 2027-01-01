import type { EvaluationApi } from "@langwatch/evaluation-contract";

import { MemoryEvaluationLateCallRepository } from "../../repositories/memory/memory.evaluation-late-call.repository.ts";
import { EvaluationLateCallService } from "../../services/evaluation-late-call.service.ts";

/** The evaluate doors' plain JSON wait over the memory marks, for an app fixture. */
export function lateEvaluateCallsOverMemory(): Pick<EvaluationApi, "answerPlainJsonCall"> {
  const lateCalls = EvaluationLateCallService.create({
    calls: MemoryEvaluationLateCallRepository.create(),
  });
  return { answerPlainJsonCall: (input) => lateCalls.answer(input) };
}
