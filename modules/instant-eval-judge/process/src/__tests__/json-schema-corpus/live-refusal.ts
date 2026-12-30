/**
 * The one line why a live run must not start.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

export type LiveRefusal = Readonly<{ outcome: "refused"; reason: string }>;

export const refuseLiveRun = (reason: string): LiveRefusal => ({ outcome: "refused", reason });
