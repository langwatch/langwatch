import type { TraceApi, TraceOutgoingMarker } from "@langwatch/trace-contract";

/** What each kind of channel shows for hidden text, spelled out as a reader sees it. */
export const REDACTED = "[REDACTED]";
export const HIDDEN_SENTENCE = "[Hidden by this project's privacy setting]";

function redactValues({
  record,
  marker,
}: {
  record: Record<string, string>;
  marker: TraceOutgoingMarker;
}): Record<string, string> {
  return Object.fromEntries(Object.keys(record).map((key) => [key, marker]));
}

/**
 * Trace's answer for a message's text. `restricted`, a limit on any content category, hides
 * input, output, event details and custom metadata. `hiddenMetadata` names what an attribute
 * rule hides, "model" the models too. Either one hides text of no named source.
 */
export function contentRestriction({
  restricted,
  hiddenMetadata = [],
}: {
  restricted: boolean;
  hiddenMetadata?: readonly string[];
}): TraceApi["hideRestrictedContent"] {
  const readable = (values: Record<string, unknown>, marker: TraceOutgoingMarker) =>
    Object.fromEntries(
      Object.entries(values).map(([key, value]) => [
        key,
        hiddenMetadata.includes(key) ? marker : value,
      ]),
    );
  return async ({ contents, marker }) =>
    contents.map((content) => ({
      ...content,
      ...(restricted ? { input: marker, output: marker } : {}),
      ...(content.models && hiddenMetadata.includes("model") ? { models: [marker] } : {}),
      ...(content.derivedText !== undefined && (restricted || hiddenMetadata.length > 0)
        ? { derivedText: marker }
        : {}),
      ...(restricted && content.trackedEvents
        ? {
            trackedEvents: content.trackedEvents.map((event) => ({
              ...event,
              event_details: redactValues({ record: event.event_details, marker }),
            })),
          }
        : {}),
      ...(content.metadata
        ? { metadata: restricted ? { [marker]: marker } : readable(content.metadata, marker) }
        : {}),
      ...(content.attributes ? { attributes: readable(content.attributes, marker) } : {}),
    }));
}
