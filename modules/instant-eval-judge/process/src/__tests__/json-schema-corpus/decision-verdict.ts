/**
 * The verdict as the JSON must carry it: yes at 0.5 or more, or the label itself.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { FixtureDecision } from "./fixture-types.ts";

export function expectedVerdictOf({ decision }: { decision: FixtureDecision }): boolean | string {
  return "label" in decision ? decision.label : decision.probability >= 0.5;
}
