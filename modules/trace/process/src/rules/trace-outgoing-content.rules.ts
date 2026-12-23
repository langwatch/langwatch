import {
  RESERVED_INPUT_MEDIA_REFS,
  RESERVED_OUTPUT_MEDIA_REFS,
  type Protections,
  type TraceOutgoingContent,
} from "@langwatch/trace-contract";

import {
  FALLBACK_ATTRIBUTE_MAPPINGS,
  RESERVED_ATTRIBUTE_MAPPINGS,
} from "../features/legacy/rules/legacy-summary-attributes.rules.ts";
import {
  applyEventProtections,
  extractRedactionsForObject,
} from "../features/read/rules/trace-read-redaction.rules.ts";
import {
  createAttributeRedactor,
  hiddenContentCategoryRules,
} from "./trace-attribute-redaction.rules.ts";
import { traceReadMapperPorts } from "./trace-read-mapper-ports.rules.ts";
import { redactV2Content } from "./trace-read-mappers.rules.ts";

const REDACTED = "[REDACTED]";

/** The attributes behind each metadata field that is not named after its attribute. */
const RENAMED_METADATA_SOURCES: readonly (readonly [string, string | number])[] = [
  ...Object.entries(RESERVED_ATTRIBUTE_MAPPINGS),
  ...Object.entries(FALLBACK_ATTRIBUTE_MAPPINGS),
  ["langwatch.labels", "labels"],
  ["langwatch.prompt_ids", "prompt_ids"],
];

/** Every attribute a metadata field may have come from: a privacy rule names the attribute. */
function attributeNamesOf(metadataKey: string): string[] {
  return [
    metadataKey,
    `metadata.${metadataKey}`,
    ...RENAMED_METADATA_SOURCES.filter(([, key]) => key === metadataKey).map(([name]) => name),
  ];
}

type TrackedEvent = NonNullable<TraceOutgoingContent["trackedEvents"]>[number];
/** A value as the attribute rules leave it, `names` being every attribute it may have come from. */
type ReadAttribute = (names: readonly string[], value: unknown) => unknown;

/** The marker for hidden text; a trace that stored no text had nothing to hide. */
function renderHiddenText(stored: string | null | undefined): string | null {
  return stored ? REDACTED : (stored ?? null);
}

/** The media references to drop: their file URLs open the hidden content on their own. */
function hiddenMediaRefs(protections: Protections): Set<string> {
  return new Set([
    ...(protections.canSeeCapturedInput === true ? [] : [RESERVED_INPUT_MEDIA_REFS]),
    ...(protections.canSeeCapturedOutput === true ? [] : [RESERVED_OUTPUT_MEDIA_REFS]),
  ]);
}

/** Every string of the hidden input and output, so an event quoting one is redacted too. */
function hiddenStrings(content: TraceOutgoingContent, protections: Protections): Set<string> {
  return new Set([
    ...(protections.canSeeCapturedInput === true ? [] : extractRedactionsForObject(content.input)),
    ...(protections.canSeeCapturedOutput === true
      ? []
      : extractRedactionsForObject(content.output)),
  ]);
}

/** An event as the rules on its `event.*` attributes leave it; a hidden metric is left out. */
function redactAttributesOf(event: TrackedEvent, read: ReadAttribute): TrackedEvent {
  const namesOf = (part: string, key: string) => ["event", `event.${part}`, `event.${part}.${key}`];

  return {
    ...event,
    event_type: String(read(["event", "event.type"], event.event_type)),
    metrics: Object.fromEntries(
      Object.entries(event.metrics).filter(
        ([key, value]) => read(namesOf("metrics", key), value) === value,
      ),
    ),
    event_details: Object.fromEntries(
      Object.entries(event.event_details).map(([key, value]) => [
        key,
        String(read(namesOf("details", key), value)),
      ]),
    ),
  };
}

/**
 * A trace's text as `protections` let it be read, with the redaction marker where a field is
 * hidden: a message has no lock icon to explain an empty line. What nothing hides is unchanged.
 */
export function redactOutgoingContent<Content extends TraceOutgoingContent>({
  content,
  protections,
}: {
  content: Content;
  protections: Protections;
}): Content {
  const { contentPrivacy } = traceReadMapperPorts;
  const shown = redactV2Content(
    {
      input: content.input ?? null,
      output: content.output ?? null,
      params: content.metadata ?? null,
    },
    protections,
    contentPrivacy,
  );
  const redact = createAttributeRedactor({
    hidden: [
      ...(protections.hiddenAttributes ?? []),
      ...hiddenContentCategoryRules({
        protections,
        contentKeyCatalog: contentPrivacy.contentKeyCatalog,
      }),
    ],
  });
  const read: ReadAttribute = (names, value) =>
    names.reduce((shownValue, name) => redact({ [name]: shownValue })[name], value);
  const droppedKeys = hiddenMediaRefs(protections);
  const redactions = hiddenStrings(content, protections);

  return {
    ...content,
    input: shown.inputRedacted ? renderHiddenText(content.input) : shown.input,
    output: shown.outputRedacted ? renderHiddenText(content.output) : shown.output,
    ...(shown.params
      ? {
          metadata: Object.fromEntries(
            Object.entries(shown.params)
              .filter(([key]) => !droppedKeys.has(key))
              .map(([key, value]) => [key, read(attributeNamesOf(key), value)]),
          ),
        }
      : {}),
    ...(content.trackedEvents
      ? {
          trackedEvents: content.trackedEvents.map((event) =>
            redactAttributesOf(applyEventProtections(event, protections, redactions), read),
          ),
        }
      : {}),
  };
}
