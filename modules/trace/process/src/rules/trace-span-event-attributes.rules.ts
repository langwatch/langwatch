/**
 * A span event's attributes as the viewer's attribute and input rules leave them. Scores are
 * listed by a short name (`score`), the rules name what the store holds (`event.metrics.score`).
 * @see modules/trace/specs/trace-span-event-scores.feature
 */
import { compileAttributePattern } from "@langwatch/data-privacy-contract";
import type { ElasticSearchEvent, Protections } from "@langwatch/trace-contract";

import { isEvaluationEvent } from "../features/read/rules/trace-evaluation-event-redaction.rules.ts";
import { redactedPlaceholder } from "./trace-attribute-redaction.rules.ts";

const HIDDEN = "[REDACTED]";

/** What a score's stored name may hold before the name it is listed by. */
const SCORE_RECORDS = ["", "metrics.", "event.metrics."];

/** A dotted name and every record it sits in: a rule on `event.details` covers all below it. */
function pathsOf(name: string): string[] {
  const parts = name.split(".");
  return parts.map((_, index) => parts.slice(0, index + 1).join("."));
}

export function visibleSpanEventAttributes({
  event,
  protections,
}: {
  event: Pick<ElasticSearchEvent, "event_type" | "event_details" | "metrics">;
  protections: Pick<Protections, "hiddenAttributes" | "canSeeCapturedInput">;
}): Record<string, unknown> {
  const rules = (protections.hiddenAttributes ?? []).map(({ pattern, visibleTo }) => ({
    regex: compileAttributePattern(pattern),
    visibleTo,
  }));
  const read = (names: readonly string[], value: unknown): unknown => {
    const paths = names.flatMap(pathsOf);
    const hiddenBy = rules.find(({ regex }) => paths.some((path) => regex.test(path)));
    return hiddenBy ? redactedPlaceholder(hiddenBy.visibleTo) : value;
  };
  // An evaluation event's own gate keeps the facts of its result.
  const hidesDetails =
    protections.canSeeCapturedInput !== true && !isEvaluationEvent(event.event_type);

  return Object.fromEntries([
    ...event.event_details.map(({ key, value }): [string, unknown] => [
      key,
      hidesDetails ? HIDDEN : read([key], value),
    ]),
    ...event.metrics.map(({ key, value }): [string, unknown] => [
      key,
      read(
        SCORE_RECORDS.map((record) => `${record}${key}`),
        value,
      ),
    ]),
  ]);
}
