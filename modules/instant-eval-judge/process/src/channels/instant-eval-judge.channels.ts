import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { Logger } from "@langwatch/observability";

import type { InstantEvalClassifierChannel } from "./instant-eval-classifier.channel.ts";
import type { InstantEvalDecisionModelChannel } from "./instant-eval-decision-model.channel.ts";
import type { InstantEvalHostedDecisionsChannel } from "./instant-eval-hosted-decisions.channel.ts";
import type { InstantEvalLlmJudgeChannel } from "./instant-eval-llm-judge.channel.ts";

/** Where an own decision model's provider tokens are written (ADR-193). */
export type InstantEvalProviderSpend = Pick<GatewayApi, "recordProviderUsage">;

/**
 * The gateway key's first read, run once every module has resolved: a bound API refuses calls
 * while the process is constructing. It never refuses start: a key that is not structural or
 * cannot be read is logged, and the legs stay shut until a later read finds it structural.
 */
export interface InstantEvalGatewayKeyCheck {
  verify(): Promise<void>;
}

/** The routed legs on the search bar's own gateway key. */
export interface InstantEvalSmartSearchLegs {
  readonly hostedDecisions: InstantEvalHostedDecisionsChannel;
  readonly llmJudge: InstantEvalLlmJudgeChannel;
  readonly gatewayKeyCheck?: InstantEvalGatewayKeyCheck;
}

/** Every channel the judge holds; no classifier unless LangWatch Cloud holds the key. */
export interface InstantEvalJudgeChannels {
  readonly classifier: InstantEvalClassifierChannel | undefined;
  /** An organization's own decision model, on any install (ADR-182 decision 7). */
  readonly decisionModels: InstantEvalDecisionModelChannel;
  /** The router's Decisions leg; absent unless LangWatch Cloud holds its key. */
  readonly hostedDecisions: InstantEvalHostedDecisionsChannel | undefined;
  /** The router's LLM legs; a wire whose key is missing skips as not configured. */
  readonly llmJudge: InstantEvalLlmJudgeChannel;
  /** The spend ledger, bound to gateway (record §5): no peer edge. */
  readonly spend: InstantEvalProviderSpend;
  /** An organization's hosted model switches, bound to feature-flag (record §5): no peer edge. */
  readonly flags: Pick<FeatureFlagApi, "resolveEnabledState">;
  /** Present when the routed legs go through the gateway; the module runs it at start. */
  readonly gatewayKeyCheck?: InstantEvalGatewayKeyCheck;
  /** Present when the search bar has its own gateway key; absent, it takes the legs above. */
  readonly smartSearch?: InstantEvalSmartSearchLegs;
  /**
   * Where a route problem or a routing setting set aside at start is logged; a suite swaps it to
   * read what was said.
   */
  readonly logger?: Pick<Logger, "error">;
}
