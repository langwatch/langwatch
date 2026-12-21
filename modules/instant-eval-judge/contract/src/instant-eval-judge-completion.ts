/**
 * One completion as the leaf takes it: a conversation answered in the caller's own JSON schema,
 * by a decision when the schema fits and by one LLM call when not (ADR-004).
 * @see modules/instant-eval-judge/specs/instant-eval-judge-completion.feature
 */

import type {
  InstantEvalBilledAs,
  InstantEvalJudgeRefusalCode,
  InstantEvalSkipReason,
} from "./instant-eval-judge.api.ts";

/** The LangWatch model a completion is asked of, by its job: Instant has no LLM leg. */
export type InstantEvalCompletionJob = "instant" | "evals" | "judge";

export interface InstantEvalJudgeCompletionCall {
  readonly projectId: string;
  readonly job: InstantEvalCompletionJob;
  /** The public model id the spend row names. */
  readonly spendModel: string;
  /** The caller's system, developer or `instructions` text, as one block. */
  readonly instructions: string;
  /** The other turns, one per line as "role: text". */
  readonly transcript: string;
  /** The caller's `json_schema`: its name and the schema itself, parsed. */
  readonly schema: Readonly<{ name: string; schema: unknown }>;
  readonly requestKey?: string;
  readonly signal?: AbortSignal;
  readonly billedAs?: InstantEvalBilledAs;
}

/** Why a charged completion has no answer: nothing writable, or written outside the schema. */
export type InstantEvalCompletionIncompleteReason = "decision_unwritable" | "answer_not_in_schema";

/** Refusals that charge nothing: Instant cannot write it, no LLM is here, or none can take it. */
export type InstantEvalCompletionRefusalCode =
  | InstantEvalJudgeRefusalCode
  | "schema_needs_llm"
  | "llm_unavailable"
  | "schema_unusable";

type Spent = Readonly<{ inputTokens: number; outputTokens: number; priceUsd: number }>;

export type InstantEvalJudgeCompletionAnswer =
  | (Spent & Readonly<{ outcome: "completed"; json: string; route: "decision" | "llm" }>)
  | (Spent & Readonly<{ outcome: "incomplete"; reason: InstantEvalCompletionIncompleteReason }>)
  | Readonly<{ outcome: "refused"; code: InstantEvalCompletionRefusalCode; message: string }>
  /** The judge gave no answer and charged nothing, for the reason a System One call would give. */
  | Readonly<{ outcome: "skipped"; reason: InstantEvalSkipReason }>;
