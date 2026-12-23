import type { TraceApi } from "@langwatch/trace-contract";

export const REDACTED = "[REDACTED]";

function redactValues(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.keys(record).map((key) => [key, REDACTED]));
}

/**
 * Trace's answer for a message's text: `restricted` hides input, output and event details,
 * `hiddenMetadata` names the metadata an attribute rule hides: "model" hides the models too, and
 * either one hides text whose source nobody can name.
 */
export function contentRestriction({
  restricted,
  hiddenMetadata = [],
}: {
  restricted: boolean;
  hiddenMetadata?: readonly string[];
}): TraceApi["hideRestrictedContent"] {
  return async ({ contents }) =>
    contents.map((content) => ({
      ...content,
      ...(restricted ? { input: REDACTED, output: REDACTED } : {}),
      ...(content.models && hiddenMetadata.includes("model") ? { models: [REDACTED] } : {}),
      ...(content.derivedText !== undefined && (restricted || hiddenMetadata.length > 0)
        ? { derivedText: REDACTED }
        : {}),
      ...(restricted && content.trackedEvents
        ? {
            trackedEvents: content.trackedEvents.map((event) => ({
              ...event,
              event_details: redactValues(event.event_details),
            })),
          }
        : {}),
      ...(content.metadata
        ? {
            metadata: Object.fromEntries(
              Object.entries(content.metadata).map(([key, value]) => [
                key,
                hiddenMetadata.includes(key) ? REDACTED : value,
              ]),
            ),
          }
        : {}),
    }));
}
