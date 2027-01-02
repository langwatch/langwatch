/**
 * The judge behind a judged column. `classify` answers or skips; it throws
 * only when the judge itself is unusable, which refuses the whole query.
 * @see modules/instant-eval/specs/classifier.feature
 */

import type {
  InstantEvalClassifierLimits,
  InstantEvalJudgeCostCeiling,
  InstantEvalJudgeRouteRequest,
  InstantEvalJudgement,
  InstantEvalLateSpend,
  InstantEvalPricing,
  InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";

export interface InstantEvalClassifyRequest {
  /**
   * The project the text is judged for — not for the judgement, which never
   * sees it, but for the rate: it names the share of the ceiling this request
   * draws on.
   */
  readonly projectId: string;
  /** The caller's organization, where `projectId` names a rate share and no project. */
  readonly organizationId?: string;
  /**
   * The text to judge, as long as the caller has it. Deliberately not pre-cut:
   * only the judge knows what its own questions cost, so it cuts to its budget
   * and reports having done so.
   */
  readonly text: string;
  /** Every question about that text, asked in one request. */
  readonly questions: readonly InstantEvalQuestion[];
  /** The route a routed judged query sends; only LangWatch's cloud judge reads it (ADR-190). */
  readonly route?: InstantEvalJudgeRouteRequest;
  /** That query's spend cap, shared by its every request (ADR-190 decision 13). */
  readonly costCeiling?: InstantEvalJudgeCostCeiling;
  /** Told what a routed send cost when its usage came only after the request gave it up. */
  readonly onLateSpend?: (spend: InstantEvalLateSpend) => void;
  /** Told when the hosted classifier answered and its usage was lost, also when the call throws. */
  readonly onUsageUnread?: () => void;
  /** True for a sentence typed in the search bar, sent on its own key where LangWatch has one. */
  readonly isSmartSearch?: boolean;
}

export interface InstantEvalJudgeChannel {
  readonly limits: InstantEvalClassifierLimits;
  readonly pricing: InstantEvalPricing;
  classify(
    request: InstantEvalClassifyRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalJudgement>;
  /** Releases the transport, where the implementation holds one. */
  close?(): Promise<void>;
  /** Whether it judges for this organization; absent judges for every one. */
  isAvailableForOrganization?(organizationId: string): Promise<boolean>;
}
