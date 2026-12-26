import {
  type Evaluator,
  type EvaluatorApi,
  type JudgeExample,
} from "@langwatch/evaluator-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { EvaluationDraftExamplesService } from "../../features/execution/services/evaluation-draft-examples.service.ts";

export const TAUGHT_EVALUATOR_ID = "evaluator-taught";
export const EXAMPLE_TEXT = "I was charged twice";

export const exampleOf = (annotationId: string): JudgeExample => ({
  annotationId,
  variables: { input: EXAMPLE_TEXT },
  expected: { passed: true },
  note: "",
});

/**
 * A saved yes or no judge whose version 1 holds one example and version 2 two; the "production"
 * label stands on version 1. A test may correct one more result while a run is under way.
 */
export function taughtJudge() {
  const versions = [[exampleOf("first")], [exampleOf("first"), exampleOf("second")]];
  const at = (version: number): Evaluator => ({
    id: TAUGHT_EVALUATOR_ID,
    projectId: "proj-1",
    name: "Refund given",
    slug: null,
    type: "evaluator",
    config: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "Was it paid?" } },
    engine: { kind: "llm_judge", resultType: "pass_fail", examples: versions[version - 1] },
    workflowId: null,
    copiedFromEvaluatorId: null,
    archivedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    version,
  });
  const examples = EvaluationDraftExamplesService.create({
    evaluators: createApiFixture<EvaluatorApi>({
      getById: async ({ version = versions.length }) => at(version),
      atLabelOrLatest: async ({ evaluator, label }) => (label === "production" ? at(1) : evaluator),
    }),
  });
  const correctOneMore = () => void versions.push([...(versions.at(-1) ?? []), exampleOf("third")]);
  return { examples, correctOneMore };
}
