/**
 * evaluators.prompt_conditions (ADR-202): how many saved judges, and monitors with a judge prompt
 * of their own, hold `{% %}` tags, per form, and which ones. Ids and counts only, never the text.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type { EvaluatorApi, EvaluatorPromptTagCounts } from "@langwatch/evaluator-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type {
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import { pageInputOf, pageOf } from "../rules/staff-access-function.rules.ts";

type JudgePromptReadsDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "findPromptConditions">;
  monitors: Pick<MonitorApi, "findPromptConditions">;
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
    const [evaluators, monitors] = await Promise.all([
      this.deps.evaluators.findPromptConditions(),
      this.deps.monitors.findPromptConditions(),
    ]);
    const rows = [
      ...evaluators.map((row) => ({ kind: "evaluator" as const, ...row })),
      ...monitors.map((row) => ({ kind: "monitor" as const, ...row })),
    ];
    return {
      evaluatorsByLatest: judgesPerForm(evaluators.map(({ latest }) => latest)),
      evaluatorsByOlderVersions: judgesPerForm(
        evaluators.map(({ olderVersions }) => olderVersions),
      ),
      monitorsOnOwnSettings: judgesPerForm(monitors.map(({ tags }) => tags)),
      judges: pageOf({
        rows,
        keyOf: (row) =>
          `${row.projectId} ${row.kind} ${row.kind === "evaluator" ? row.evaluatorId : row.monitorId}`,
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
