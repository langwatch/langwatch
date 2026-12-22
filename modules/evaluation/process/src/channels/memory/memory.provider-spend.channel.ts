import type { GatewayProviderUsage, GatewayProviderUsageResult } from "@langwatch/gateway-contract";

import type { EvaluationProviderSpend } from "../evaluation.channels.ts";

/** The spend ledger's twin: every usage it is handed, in order, answered as `answer` says. */
export class MemoryProviderSpendChannel implements EvaluationProviderSpend {
  readonly recorded: GatewayProviderUsage[] = [];

  static create(
    input: { answer?: () => Promise<GatewayProviderUsageResult> } = {},
  ): MemoryProviderSpendChannel {
    return new MemoryProviderSpendChannel(
      input.answer ?? (() => Promise.resolve({ status: "recorded" })),
    );
  }

  private constructor(private readonly answer: () => Promise<GatewayProviderUsageResult>) {}

  recordProviderUsage(input: GatewayProviderUsage): Promise<GatewayProviderUsageResult> {
    this.recorded.push(input);
    return this.answer();
  }
}
