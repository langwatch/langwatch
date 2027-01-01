/**
 * How much of a run's trace the scenario judge is shown at once. Past the SDK's own limit it shows
 * only span names and offers tools to read the rest. LangWatch Judge (preview) answers in one call
 * and never uses those tools, so it is shown every span, its longest values shortened to fit.
 * @see modules/scenario/specs/judge-preview.feature
 */

import { JUDGE_PREVIEW_LITELLM_MODEL, type LiteLLMParams } from "@langwatch/scenario-contract";

import { fitSpansForJudge } from "./judge-trace-fit.rules.ts";

/**
 * In the SDK's estimate of 4 bytes a token: 4 MB of digest, which fits the endpoint's 16 MB body
 * with its JSON escaping. Past it the judge is told that only the span structure is shown.
 */
const JUDGE_PREVIEW_DIGEST_MAX_TOKENS = 1_000_000;

interface JudgeTraceView {
  /** Shortens the spans before the judge reads them; absent, it reads them as they are. */
  fit?: typeof fitSpansForJudge;
  /** The judge agent's own setting; empty, it keeps the SDK's limit. */
  digestLimit: { tokenThreshold?: number };
}

/** What LangWatch Judge (preview) is shown of a trace; any other model keeps the SDK's own view. */
export function judgeTraceViewOf({
  judgeParams,
}: {
  judgeParams: Pick<LiteLLMParams, "model">;
}): JudgeTraceView {
  return judgeParams.model === JUDGE_PREVIEW_LITELLM_MODEL
    ? { fit: fitSpansForJudge, digestLimit: { tokenThreshold: JUDGE_PREVIEW_DIGEST_MAX_TOKENS } }
    : { digestLimit: {} };
}
