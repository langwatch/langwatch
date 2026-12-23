import {
  canReadCapturedContent,
  RESERVED_INPUT_MEDIA_REFS,
  RESERVED_OUTPUT_MEDIA_REFS,
  traceAttributeSources,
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
  redactObject,
} from "../features/read/rules/trace-read-redaction.rules.ts";
import {
  createAttributeRedactor,
  hiddenContentCategoryRules,
} from "./trace-attribute-redaction.rules.ts";
import { traceReadMapperPorts } from "./trace-read-mapper-ports.rules.ts";
import { redactV2Content } from "./trace-read-mappers.rules.ts";

const REDACTED = "[REDACTED]";

/** The trace attribute behind each metadata field that is not named after it. */
const RENAMED_METADATA_SOURCES: readonly (readonly [string, string | number])[] = [
  ...Object.entries(RESERVED_ATTRIBUTE_MAPPINGS),
  ...Object.entries(FALLBACK_ATTRIBUTE_MAPPINGS),
  ["langwatch.labels", "labels"],
  ["langwatch.prompt_ids", "prompt_ids"],
];

/** Every attribute a metadata field may have come from: a privacy rule names the attribute. */
function attributeNamesOf(metadataKey: string): string[] {
  const attributes = [
    metadataKey,
    `metadata.${metadataKey}`,
    ...RENAMED_METADATA_SOURCES.filter(([, key]) => key === metadataKey).map(([name]) => name),
  ];
  return attributes.flatMap((attribute) => [attribute, ...traceAttributeSources({ attribute })]);
}

/** The attributes a trace's models may have come from. */
const MODEL_ATTRIBUTE_NAMES = ["model", "models"].flatMap(attributeNamesOf);

/** A dotted name with every object it sits in: a rule on `event.details` covers all below it. */
function pathsTo(name: string): string[] {
  const parts = name.split(".");
  return parts.map((_, index) => parts.slice(0, index + 1).join("."));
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

/** Every hidden string of the trace and its steps, so visible text quoting one is redacted too. */
function hiddenStrings(content: TraceOutgoingContent, protections: Protections): Set<string> {
  const stringsOf = (side: "input" | "output") =>
    [content[side], ...(content.spans ?? []).map((span) => span[side])].flatMap((value) =>
      extractRedactionsForObject(value),
    );

  return new Set([
    ...(protections.canSeeCapturedInput === true ? [] : stringsOf("input")),
    ...(protections.canSeeCapturedOutput === true ? [] : stringsOf("output")),
  ]);
}

/** An event as the rules on its `event.*` attributes leave it; a hidden metric is left out. */
function redactAttributesOf(event: TrackedEvent, read: ReadAttribute): TrackedEvent {
  return {
    ...event,
    event_type: String(read(["event.type"], event.event_type)),
    metrics: Object.fromEntries(
      Object.entries(event.metrics).filter(
        ([key, value]) => read([`event.metrics.${key}`], value) === value,
      ),
    ),
    event_details: Object.fromEntries(
      Object.entries(event.event_details).map(([key, value]) => [
        key,
        String(read([`event.details.${key}`], value)),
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
  const hidden = [
    ...(protections.hiddenAttributes ?? []),
    ...hiddenContentCategoryRules({
      protections,
      contentKeyCatalog: contentPrivacy.contentKeyCatalog,
    }),
  ];
  const redact = createAttributeRedactor({ hidden });
  const read: ReadAttribute = (names, value) =>
    names
      .flatMap(pathsTo)
      .reduce((shownValue, path) => redact({ [path]: shownValue })[path], value);
  const droppedKeys = hiddenMediaRefs(protections);
  const redactions = hiddenStrings(content, protections);
  const hidesModels =
    !!content.models?.length && read(MODEL_ATTRIBUTE_NAMES, content.models) !== content.models;
  // Costs are left out: an unknown reader never sees them, so they would hide every project's text.
  const hidesDerivedText =
    content.derivedText !== undefined &&
    (hidden.length > 0 || !canReadCapturedContent(protections));

  return {
    ...content,
    input: shown.inputRedacted
      ? renderHiddenText(content.input)
      : redactObject(shown.input, redactions),
    output: shown.outputRedacted
      ? renderHiddenText(content.output)
      : redactObject(shown.output, redactions),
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
    ...(hidesModels ? { models: [REDACTED] } : {}),
    ...(hidesDerivedText ? { derivedText: REDACTED } : {}),
  };
}
