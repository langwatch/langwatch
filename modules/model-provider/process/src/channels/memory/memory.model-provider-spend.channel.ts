import type { GatewayProviderUsage, GatewayProviderUsageResult } from "@langwatch/gateway-contract";

import type { ModelProviderSpend } from "../model-provider.channels.ts";

/** The spend ledger's twin: every usage it is handed, in order, answered as `answer` says. */
export class MemoryModelProviderSpendChannel implements ModelProviderSpend {
  readonly recorded: GatewayProviderUsage[] = [];

  static create(
    input: { answer?: () => Promise<GatewayProviderUsageResult> } = {},
  ): MemoryModelProviderSpendChannel {
    return new MemoryModelProviderSpendChannel(
      input.answer ?? (() => Promise.resolve({ status: "recorded" })),
    );
  }

  private constructor(private readonly answer: () => Promise<GatewayProviderUsageResult>) {}

  recordProviderUsage(input: GatewayProviderUsage): Promise<GatewayProviderUsageResult> {
    this.recorded.push(input);
    return this.answer();
  }
}
