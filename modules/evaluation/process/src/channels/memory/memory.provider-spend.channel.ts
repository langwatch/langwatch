import type {
  GatewayApi,
  GatewayProviderUsage,
  GatewayProviderUsageResult,
} from "@langwatch/gateway-contract";

import type { EvaluationProviderSpend } from "../evaluation.channels.ts";

type BudgetCheck = GatewayApi["checkOnlineEvaluationBudget"];

/** The spend ledger's twin: every usage it is handed, in order, answered as `answer` says. */
export class MemoryProviderSpendChannel implements EvaluationProviderSpend {
  readonly recorded: GatewayProviderUsage[] = [];

  static create(
    input: {
      answer?: () => Promise<GatewayProviderUsageResult>;
      checkBudget?: BudgetCheck;
    } = {},
  ): MemoryProviderSpendChannel {
    return new MemoryProviderSpendChannel(
      input.answer ?? (() => Promise.resolve({ status: "recorded" })),
      input.checkBudget ?? (() => Promise.resolve({ decision: "allow" })),
    );
  }

  private constructor(
    private readonly answer: () => Promise<GatewayProviderUsageResult>,
    private readonly checkBudget: BudgetCheck,
  ) {}

  checkOnlineEvaluationBudget(...input: Parameters<BudgetCheck>): ReturnType<BudgetCheck> {
    return this.checkBudget(...input);
  }

  recordProviderUsage(input: GatewayProviderUsage): Promise<GatewayProviderUsageResult> {
    this.recorded.push(input);
    return this.answer();
  }
}
