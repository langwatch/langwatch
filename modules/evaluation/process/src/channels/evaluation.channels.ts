import type { GatewayApi } from "@langwatch/gateway-contract";

import type { EvaluationInstantEvalResults } from "./evaluation-instant-eval-results.channel.ts";
import type { EvaluationMediaLinkChannel } from "./evaluation-media-link.channel.ts";
import type { EvaluationTopics } from "./evaluation-topics.channel.ts";
import type { LangevalsChannel } from "./langevals.channel.ts";
import type { LanguageDetectionChannel } from "./language-detection.channel.ts";

/**
 * The gateway's spend ledger and budgets: where langevals' provider usage is written (ADR-193),
 * and what an online evaluation asks before its judge call (ADR-275).
 */
export type EvaluationProviderSpend = Pick<
  GatewayApi,
  "recordProviderUsage" | "checkOnlineEvaluationBudget"
>;

/** Every channel evaluation holds; langevals answers skipped where no endpoint is set. */
export interface EvaluationChannels {
  readonly langevals: LangevalsChannel;
  /** Language detection in nlpgo; langevals answers where nlpgo has no route for it (ADR-281). */
  readonly languageDetection: LanguageDetectionChannel;
  readonly spend: EvaluationProviderSpend;
  /** A monitor's kept Instant Evals verdicts in instant-eval's eval_results (ADR-189 section 5). */
  readonly instantEvalResults: EvaluationInstantEvalResults;
  /** Topic clustering of a batch window's items (ADR-262). */
  readonly topics: EvaluationTopics;
  /** The public address of an image or audio clip a judge is asked about (ADR-238 decision 9). */
  readonly mediaLinks: EvaluationMediaLinkChannel;
}
