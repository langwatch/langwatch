/**
 * One send a live run will make, with what it may cost, and what the send reported back.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { InstantEvalJudgeBackendKind } from "@langwatch/instant-eval-judge-contract";

export interface LiveCall {
  readonly fixtureId: string;
  readonly backend: string;
  readonly kind: InstantEvalJudgeBackendKind;
  /** `schema`: the caller's schema as the tool. `direct`: the rule's question asked as it is. */
  readonly role: "schema" | "direct";
  readonly expectedNanoUsd: number;
  readonly worstNanoUsd: number;
}

export interface LiveSendResult {
  /**
   * What was read of the tokens billed. Without input tokens, or without output tokens that
   * have a price, the usage was not read and the call is charged its worst case.
   */
  readonly usage?: Readonly<{ inputTokens: number; outputTokens?: number }>;
  /** Whether the answer was valid in the caller's schema. */
  readonly conforms: boolean;
  /** Which side or label the answer took, for the table's same-verdict column. */
  readonly verdict?: boolean | string;
}
