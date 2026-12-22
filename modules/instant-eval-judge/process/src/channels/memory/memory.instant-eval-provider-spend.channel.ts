import type { GatewayProviderUsage, GatewayProviderUsageResult } from "@langwatch/gateway-contract";

import type { InstantEvalProviderSpend } from "../instant-eval-judge.channels.ts";

/** The spend ledger's twin: every usage it is handed, in order, answered as `answer` says. */
export class MemoryInstantEvalProviderSpendChannel implements InstantEvalProviderSpend {
  readonly recorded: GatewayProviderUsage[] = [];

  static create(
    input: { answer?: () => Promise<GatewayProviderUsageResult> } = {},
  ): MemoryInstantEvalProviderSpendChannel {
    return new MemoryInstantEvalProviderSpendChannel(
      input.answer ?? (() => Promise.resolve({ status: "recorded" })),
    );
  }

  private constructor(private readonly answer: () => Promise<GatewayProviderUsageResult>) {}

  recordProviderUsage(input: GatewayProviderUsage): Promise<GatewayProviderUsageResult> {
    this.recorded.push(input);
    return this.answer();
  }
}
