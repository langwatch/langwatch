/**
 * A trace's events under the viewer's attribute rules. A rule names the attribute an event was
 * stored under (`event.details.comment`), the event only the last part of it (`comment`).
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { Event, Protections } from "@langwatch/trace-contract";

import { createAttributeRedactor } from "./trace-attribute-redaction.rules.ts";
import { pathsTo } from "./trace-outgoing-content.rules.ts";

/** An event as the rules on its attributes leave it; a hidden metric is left out, as a number. */
export function applyEventAttributeRules({
  event,
  protections,
}: {
  event: Event;
  protections: Pick<Protections, "hiddenAttributes">;
}): Event {
  if (!protections.hiddenAttributes?.length) return event;
  const redact = createAttributeRedactor({ hidden: protections.hiddenAttributes });
  const read = (name: string, value: unknown): unknown =>
    pathsTo(name).reduce((shown, path) => redact({ [path]: shown })[path], value);

  return {
    ...event,
    event_type: String(read("event.type", event.event_type)),
    metrics: Object.fromEntries(
      Object.entries(event.metrics).filter(
        ([key, value]) => read(`event.metrics.${key}`, value) === value,
      ),
    ),
    event_details: Object.fromEntries(
      Object.entries(event.event_details).map(([key, value]) => [
        key,
        String(read(`event.details.${key}`, value)),
      ]),
    ),
  };
}
