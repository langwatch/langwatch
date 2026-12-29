/**
 * The fields a legacy trace names in its own words (`user_id`, a span's `model`, an event's
 * metrics) without the values of attributes a data-privacy rule restricts from the reader.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { Event, Protections, Span, Trace } from "@langwatch/trace-contract";

import { createAttributeRedactor } from "./trace-attribute-redaction.rules.ts";
import { VENDOR_ATTRIBUTES } from "./trace-field-attributes.rules.ts";
import { attributeNamesOf, pathsTo } from "./trace-outgoing-content.rules.ts";

type AttributeRules = Pick<Protections, "hiddenAttributes">;
/** A value as the rules leave it, `names` being every attribute it may have come from. */
type ReadField = (names: readonly string[], value: unknown) => unknown;

export const MODEL_NAMES = attributeNamesOf("model").flatMap(pathsTo);
const SPAN_TYPE_NAMES = pathsTo("langwatch.span.type");
const VENDOR_NAMES = VENDOR_ATTRIBUTES.flatMap(pathsTo);
const CONTEXTS_NAMES = pathsTo("langwatch.rag.contexts");
/** What a span reads as when its own type is restricted: the type that says nothing. */
const PLAIN_SPAN_TYPE = "span";

const hasRules = ({ hiddenAttributes }: AttributeRules): boolean =>
  Boolean(hiddenAttributes?.length);

function fieldReader({ hiddenAttributes = [] }: AttributeRules): ReadField {
  const redact = createAttributeRedactor({ hidden: hiddenAttributes });
  return (names, value) => names.reduce((shown, name) => redact({ [name]: shown })[name], value);
}

/** Metadata read by every attribute a field may come from, not only by the field's own name. */
export function redactRestrictedMetadata({
  metadata,
  protections,
}: {
  metadata: Trace["metadata"];
  protections: AttributeRules;
}): Trace["metadata"] {
  if (!hasRules(protections)) return metadata;
  const read = fieldReader(protections);
  const shown = Object.entries(metadata).map(([key, value]) => [
    key,
    value == null ? value : read(attributeNamesOf(key).flatMap(pathsTo), value),
  ]);
  return Object.fromEntries(shown) as Trace["metadata"];
}

/** A span without the model, vendor, documents or type copied from a restricted attribute. */
export function redactRestrictedSpanFields<T extends Span>({
  span,
  protections,
}: {
  span: T;
  protections: AttributeRules;
}): T {
  if (!hasRules(protections)) return span;
  const read = fieldReader(protections);
  const hides = (names: readonly string[], value: unknown) =>
    value != null && read(names, value) !== value;
  return {
    ...span,
    ...("model" in span && hides(MODEL_NAMES, span.model) && { model: null }),
    ...("vendor" in span && hides(VENDOR_NAMES, span.vendor) && { vendor: null }),
    ...("contexts" in span && hides(CONTEXTS_NAMES, span.contexts) && { contexts: [] }),
    ...(hides(SPAN_TYPE_NAMES, span.type) && { type: PLAIN_SPAN_TYPE }),
  };
}

/** An event as its `event.*` rules leave it; a hidden metric is left out, being a number. */
export function redactRestrictedEvent({
  event,
  protections,
}: {
  event: Event;
  protections: AttributeRules;
}): Event {
  if (!hasRules(protections)) return event;
  const read = fieldReader(protections);
  return {
    ...event,
    event_type: String(read(pathsTo("event.type"), event.event_type)),
    metrics: Object.fromEntries(
      Object.entries(event.metrics).filter(
        ([key, value]) => read(pathsTo(`event.metrics.${key}`), value) === value,
      ),
    ),
    event_details: Object.fromEntries(
      Object.entries(event.event_details).map(([key, value]) => [
        key,
        String(read(pathsTo(`event.details.${key}`), value)),
      ]),
    ),
  };
}
