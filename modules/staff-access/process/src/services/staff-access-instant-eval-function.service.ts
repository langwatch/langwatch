/**
 * The write ops function `instant_eval.set_monthly_maximum` (ADR-202), through the judge's
 * `*Api` (§3).
 * Spec: modules/instant-eval/specs/instant-eval-monthly-maximum.feature
 */
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import type {
  STAFF_ACCESS_INSTANT_EVAL_FUNCTIONS,
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import type { StaffAccessCalledFunctionRuns } from "../rules/staff-access-function.rules.ts";

type InstantEvalFunctionDeps = Readonly<{
  judge: Pick<InstantEvalJudgeApi, "setMonthlyMaximum">;
}>;

export class StaffAccessInstantEvalFunctionService {
  readonly reads: StaffAccessCalledFunctionRuns<keyof typeof STAFF_ACCESS_INSTANT_EVAL_FUNCTIONS>;

  private constructor(private readonly deps: InstantEvalFunctionDeps) {
    this.reads = { "instant_eval.set_monthly_maximum": (call) => this.setMonthlyMaximum(call) };
  }

  static create(deps: InstantEvalFunctionDeps): StaffAccessInstantEvalFunctionService {
    return new StaffAccessInstantEvalFunctionService(deps);
  }

  private async setMonthlyMaximum({
    input,
    organizationId,
  }: Readonly<{
    input: StaffAccessFunctionInput<"instant_eval.set_monthly_maximum">;
    organizationId: string;
  }>): Promise<StaffAccessFunctionOutput<"instant_eval.set_monthly_maximum">> {
    const { monthlyMaximumUsd, isUsageBilled, spendNanoUsd } =
      await this.deps.judge.setMonthlyMaximum({
        organizationId,
        monthlyMaximumUsd: input.monthlyMaximumUsd ?? null,
      });
    const isApplied = monthlyMaximumUsd !== null && !isUsageBilled;
    return { monthlyMaximumUsd, isApplied, usedNanoUsd: spendNanoUsd };
  }
}
