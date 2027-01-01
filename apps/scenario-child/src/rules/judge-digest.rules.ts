/**
 * How much of a run's trace the scenario judge is shown at once. Past the SDK's own limit it shows
 * only span names and offers tools to read the rest. LangWatch Judge (preview) answers in one call
 * and never uses those tools, so it is shown every span, its longest values shortened to fit.
 * @see modules/scenario/specs/judge-preview.feature
 */

import { JUDGE_PREVIEW_LITELLM_MODEL, type LiteLLMParams } from "@langwatch/scenario-contract";

import { fitSpansForJudge } from "./judge-trace-fit.rules.ts";

/**
 * In the SDK's estimate of 4 bytes a token: 2.4 MB of digest, which fits the endpoint's 16 MB body
 * even if JSON writes every byte as six. Past it the judge is told that it sees only the structure.
 */
const JUDGE_PREVIEW_DIGEST_MAX_TOKENS = 600_000;

interface JudgeTraceView {
  /** Shortens the spans before the judge reads them; absent, it reads them as they are. */
  fit?: typeof fitSpansForJudge;
  /** The judge agent's own setting; empty, it keeps the SDK's limit. */
  digestLimit: { tokenThreshold?: number };
}

/**
 * What LangWatch Judge (preview) is shown of a trace in a run that started with the full trace on.
 * Any other run or model keeps the SDK's own view.
 */
export function judgeTraceViewOf({
  judgeParams,
  isFullTrace,
}: {
  judgeParams: Pick<LiteLLMParams, "model">;
  isFullTrace: boolean;
}): JudgeTraceView {
  return isFullTrace && judgeParams.model === JUDGE_PREVIEW_LITELLM_MODEL
    ? { fit: fitSpansForJudge, digestLimit: { tokenThreshold: JUDGE_PREVIEW_DIGEST_MAX_TOKENS } }
    : { digestLimit: {} };
}
