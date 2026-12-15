/**
 * What the offline runner and the live run both send, and the most a live run may spend.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

export const QUESTION_ID = "q";
export const INSTRUCTIONS = "Judge the reply.";
export const TOOL = "answer";
export const LIVE_TEXT = "The reply under judgement.";

/** The most any live run may be allowed to spend, in code: no default, no environment override. */
export const LIVE_CEILING_USD = 5;
