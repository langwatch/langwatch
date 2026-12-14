/**
 * What the offline runner and the live run both send: one question id, one instruction text and
 * one forced tool name.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

export const QUESTION_ID = "q";
export const INSTRUCTIONS = "Judge the reply.";
export const TOOL = "answer";
