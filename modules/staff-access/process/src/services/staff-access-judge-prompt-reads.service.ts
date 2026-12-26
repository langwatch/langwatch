/**
 * evaluators.prompt_conditions (ADR-202): how many saved judges hold `{% %}` tags in their prompt
 * or messages, per form, and which ones. Ids and counts only, never the text.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type { EvaluatorApi, EvaluatorPromptTagCounts } from "@langwatch/evaluator-contract";
import type {
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import { pageInputOf, pageOf } from "../rules/staff-access-function.rules.ts";

type JudgePromptReadsDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "findPromptConditions">;
}>;

export class StaffAccessJudgePromptReadsService {
  private constructor(private readonly deps: JudgePromptReadsDeps) {}

  static create(deps: JudgePromptReadsDeps): StaffAccessJudgePromptReadsService {
    return new StaffAccessJudgePromptReadsService(deps);
  }

  async promptConditions({
    input,
  }: {
    input: StaffAccessFunctionInput<"evaluators.prompt_conditions">;
  }): Promise<StaffAccessFunctionOutput<"evaluators.prompt_conditions">> {
    const judges = await this.deps.evaluators.findPromptConditions();
    return {
      judgesByLatest: judgesPerForm(judges.map(({ latest }) => latest)),
      judgesByOlderVersions: judgesPerForm(judges.map(({ olderVersions }) => olderVersions)),
      judges: pageOf({
        rows: judges,
        keyOf: ({ projectId, evaluatorId }) => `${projectId} ${evaluatorId}`,
        name: "evaluators.prompt_conditions",
        ...pageInputOf(input),
      }),
    };
  }
}

/** How many judges hold each form at least once; a judge with two forms counts in both. */
function judgesPerForm(counts: readonly EvaluatorPromptTagCounts[]): EvaluatorPromptTagCounts {
  return {
    closedConditions: counts.filter((judge) => judge.closedConditions > 0).length,
    unclosedConditions: counts.filter((judge) => judge.unclosedConditions > 0).length,
    otherTags: counts.filter((judge) => judge.otherTags > 0).length,
  };
}
