/**
 * The output cap of one live call: the live cap, or the backend's own when that is lower.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

const LIVE_OUTPUT_CAP_TOKENS = 4_000;

export function liveOutputCapOf(config: { maxOutputTokens?: number | undefined }): number {
  return Math.min(LIVE_OUTPUT_CAP_TOKENS, config.maxOutputTokens ?? LIVE_OUTPUT_CAP_TOKENS);
}
