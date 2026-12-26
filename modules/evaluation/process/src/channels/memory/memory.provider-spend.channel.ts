import type {
  GatewayProviderUsage,
  GatewayProviderUsageResult,
  OnlineEvaluationBudgetCheck,
  OnlineEvaluationBudgetCheckInput,
} from "@langwatch/gateway-contract";

import type { EvaluationProviderSpend } from "../evaluation.channels.ts";

/** The spend ledger's twin: every usage and budget check it is handed, answered as told. */
export class MemoryProviderSpendChannel implements EvaluationProviderSpend {
  readonly recorded: GatewayProviderUsage[] = [];
  readonly checked: OnlineEvaluationBudgetCheckInput[] = [];

  static create(
    input: {
      answer?: () => Promise<GatewayProviderUsageResult>;
      check?: (input: OnlineEvaluationBudgetCheckInput) => Promise<OnlineEvaluationBudgetCheck>;
    } = {},
  ): MemoryProviderSpendChannel {
    return new MemoryProviderSpendChannel(
      input.answer ?? (() => Promise.resolve({ status: "recorded" })),
      input.check ?? (() => Promise.resolve({ decision: "allow" })),
    );
  }

  private constructor(
    private readonly answer: () => Promise<GatewayProviderUsageResult>,
    private readonly check: (
      input: OnlineEvaluationBudgetCheckInput,
    ) => Promise<OnlineEvaluationBudgetCheck>,
  ) {}

  checkOnlineEvaluationBudget(
    input: OnlineEvaluationBudgetCheckInput,
  ): Promise<OnlineEvaluationBudgetCheck> {
    this.checked.push(input);
    return this.check(input);
  }

  recordProviderUsage(input: GatewayProviderUsage): Promise<GatewayProviderUsageResult> {
    this.recorded.push(input);
    return this.answer();
  }
}
