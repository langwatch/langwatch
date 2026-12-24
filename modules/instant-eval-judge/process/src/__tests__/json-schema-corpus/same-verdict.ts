/**
 * Whether the JSON carries the verdict the decision gave: the same side, or the same label.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import { expectedVerdictOf } from "./decision-verdict.ts";
import type { FixtureDecision } from "./fixture-types.ts";
import { verdictOfJson } from "./json-verdict.ts";

export function isSameVerdict({
  json,
  verdictField,
  decision,
}: {
  json: unknown;
  verdictField: string;
  decision: FixtureDecision;
}): boolean {
  return verdictOfJson({ json, verdictField }) === expectedVerdictOf({ decision });
}
