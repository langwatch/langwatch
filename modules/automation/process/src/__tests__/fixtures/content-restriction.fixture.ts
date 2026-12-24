import type { TraceApi } from "@langwatch/trace-contract";

export const REDACTED = "[REDACTED]";

function redactValues(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.keys(record).map((key) => [key, REDACTED]));
}

/**
 * Trace's answer for a message's text. `restricted` hides input, output and event details;
 * `hidesTools`, a limit on tool calls, custom metadata too. `hiddenMetadata` names what an
 * attribute rule hides, "model" the models too. Any of them hides text of no named source.
 */
export function contentRestriction({
  restricted: hidesText,
  hidesTools = false,
  hiddenMetadata = [],
}: {
  restricted: boolean;
  hidesTools?: boolean;
  hiddenMetadata?: readonly string[];
}): TraceApi["hideRestrictedContent"] {
  const restricted = hidesText || hidesTools;
  const readable = (values: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(values).map(([key, value]) => [
        key,
        hiddenMetadata.includes(key) ? REDACTED : value,
      ]),
    );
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
        ? { metadata: hidesTools ? { [REDACTED]: REDACTED } : readable(content.metadata) }
        : {}),
      ...(content.attributes ? { attributes: readable(content.attributes) } : {}),
    }));
}
