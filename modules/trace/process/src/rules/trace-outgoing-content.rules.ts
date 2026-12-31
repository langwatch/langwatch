import { CONTENT_KEY_CATALOG } from "@langwatch/data-privacy-contract";
import {
  canReadCapturedContent,
  RESERVED_INPUT_MEDIA_REFS,
  RESERVED_OUTPUT_MEDIA_REFS,
  reservedTraceMetadataSchema,
  traceAttributeSources,
  type Protections,
  type TraceOutgoingContent,
  type TraceOutgoingMarker,
} from "@langwatch/trace-contract";

import {
  FALLBACK_ATTRIBUTE_MAPPINGS,
  RESERVED_ATTRIBUTE_MAPPINGS,
} from "../features/legacy/rules/legacy-summary-attributes.rules.ts";
import {
  type AttributeRedactor,
  createAttributeRedactor,
  hiddenContentCategoryRules,
} from "./trace-attribute-redaction.rules.ts";

/** The trace attribute behind each metadata field that is not named after it. */
const RENAMED_METADATA_SOURCES: readonly (readonly [string, string | number])[] = [
  ...Object.entries(RESERVED_ATTRIBUTE_MAPPINGS),
  ...Object.entries(FALLBACK_ATTRIBUTE_MAPPINGS),
  ["langwatch.labels", "labels"],
  ["langwatch.prompt_ids", "prompt_ids"],
];

/** The metadata LangWatch reads or stamps itself: whose trace it is, its topic, model and SDK. */
const OWN_METADATA_KEYS: ReadonlySet<string> = new Set([
  ...Object.values(RESERVED_ATTRIBUTE_MAPPINGS).map(String),
  "labels",
  "topic_id",
  "subtopic_id",
  "model",
  "models",
]);

/** The field names the API itself documents, which say nothing about what was captured. */
const DOCUMENTED_METADATA_KEYS: ReadonlySet<string> = new Set(
  Object.keys(reservedTraceMetadataSchema.shape),
);

/** Every attribute a metadata field may have come from: a privacy rule names the attribute. */
export function attributeNamesOf(metadataKey: string): string[] {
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

/** Any text: only a rule on the name itself hides it. */
const PROBE = "probe";

/**
 * A value as the rules on every name it may have come from leave it. A rule on a record that holds
 * the name hides it whole; the keys inside its JSON text are read below its own name only.
 */
export function redactByNames({
  names,
  value,
  redact,
}: {
  names: readonly string[];
  value: unknown;
  redact: AttributeRedactor;
}): unknown {
  return names.reduce((shown, name) => {
    const records = pathsTo(name).slice(0, -1);
    const at = records.find((path) => redact({ [path]: PROBE })[path] !== PROBE) ?? name;
    return redact({ [at]: shown })[at];
  }, value);
}

type TrackedEvent = NonNullable<TraceOutgoingContent["trackedEvents"]>[number];
/** A value as the attribute rules leave it, `names` being every attribute it may have come from. */
type ReadAttribute = (names: readonly string[], value: unknown) => unknown;

/** Whether tool calls or system instructions are hidden, which any captured text may hold. */
function hidesConversationParts({ contentCategories }: Protections): boolean {
  return contentCategories?.tools.canSee === false || contentCategories?.system.canSee === false;
}

/** Whether a message hides captured text at all; one hidden part hides it whole. */
function hidesCapturedText(protections: Protections): boolean {
  return !canReadCapturedContent(protections) || hidesConversationParts(protections);
}

/** The metadata fields whose file URLs open the captured text on their own. */
const MEDIA_REFS: ReadonlySet<string> = new Set([
  RESERVED_INPUT_MEDIA_REFS,
  RESERVED_OUTPUT_MEDIA_REFS,
]);

/** Whether a metadata field is LangWatch's own fact about the trace, not the caller's content. */
function isOwnMetadata({ key, value }: { key: string; value: unknown }): boolean {
  const isObject = typeof value === "object" && value !== null && !Array.isArray(value);
  return OWN_METADATA_KEYS.has(key) && !isObject;
}

/** Metadata with every custom field behind one entry: the caller's names can be content too. */
function hideCustomMetadata({
  metadata,
  marker,
}: {
  metadata: Record<string, unknown>;
  marker: TraceOutgoingMarker;
}): Record<string, unknown> {
  const shown: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (MEDIA_REFS.has(key)) continue;
    if (value === null || value === undefined) {
      if (DOCUMENTED_METADATA_KEYS.has(key)) shown[key] = value;
    } else if (isOwnMetadata({ key, value })) {
      shown[key] = value;
    } else if (DOCUMENTED_METADATA_KEYS.has(key)) {
      // A list field stays a list to every reader.
      shown[key] = Array.isArray(value) ? [marker] : marker;
    } else {
      shown[marker] = marker;
    }
  }

  return shown;
}

/** Fields as the attribute rules leave them, each read by every attribute it may come from. */
function redactFields({
  fields,
  read,
}: {
  fields: Record<string, unknown>;
  read: ReadAttribute;
}): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, read(attributeNamesOf(key), value)]),
  );
}

/** An input or output, or the marker when text is hidden; text never stored stays absent. */
function renderText({
  stored,
  hidesText,
  marker,
}: {
  stored: string | null | undefined;
  hidesText: boolean;
  marker: TraceOutgoingMarker;
}): string | null {
  if (!stored) return stored ?? null;
  return hidesText ? marker : stored;
}

/** The metadata as the attribute rules leave it, custom fields behind one entry with the text. */
function redactMetadata({
  metadata,
  hidesText,
  marker,
  read,
}: {
  metadata: Record<string, unknown>;
  hidesText: boolean;
  marker: TraceOutgoingMarker;
  read: ReadAttribute;
}): Record<string, unknown> {
  const shown = redactFields({ fields: metadata, read });
  return hidesText ? hideCustomMetadata({ metadata: shown, marker }) : shown;
}

/**
 * An event as its `event.*` attribute rules leave it; a hidden metric is left out. Hidden text
 * hides every detail whole: a comment may quote any part of it.
 */
function redactEvent({
  event,
  hidesText,
  marker,
  read,
}: {
  event: TrackedEvent;
  hidesText: boolean;
  marker: TraceOutgoingMarker;
  read: ReadAttribute;
}): TrackedEvent {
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
        String(read([`event.details.${key}`], hidesText ? marker : value)),
      ]),
    ),
  };
}

/**
 * A trace's text as `protections` let a message show it, with `marker` where a field is hidden.
 * Input, output and custom metadata can repeat each other, and any of them can hold a tool call
 * or an instruction, so hiding one part hides them all whole. The rest is unchanged.
 */
export function redactOutgoingContent<Content extends TraceOutgoingContent>({
  content,
  protections: viewerProtections,
  marker,
}: {
  content: Content;
  protections: Protections;
  marker: TraceOutgoingMarker;
}): Content {
  const hidesText = hidesCapturedText(viewerProtections);
  const protections: Protections = hidesText
    ? { ...viewerProtections, canSeeCapturedInput: false, canSeeCapturedOutput: false }
    : viewerProtections;
  const hidden = [
    ...(protections.hiddenAttributes ?? []),
    ...hiddenContentCategoryRules({ protections, contentKeyCatalog: CONTENT_KEY_CATALOG }),
  ];
  // Costs are left out: an unknown reader never sees them, so they would hide every project's text.
  if (hidden.length === 0 && !hidesText) return content;

  const redact = createAttributeRedactor({ hidden, marker });
  const read: ReadAttribute = (names, value) => redactByNames({ names, value, redact });
  const { input, output, metadata, attributes, trackedEvents, models, derivedText } = content;
  const hidesModels = !!models?.length && read(MODEL_ATTRIBUTE_NAMES, models) !== models;

  return {
    ...content,
    input: renderText({ stored: input, hidesText, marker }),
    output: renderText({ stored: output, hidesText, marker }),
    ...(metadata && { metadata: redactMetadata({ metadata, hidesText, marker, read }) }),
    ...(attributes && { attributes: redactFields({ fields: attributes, read }) }),
    ...(trackedEvents && {
      trackedEvents: trackedEvents.map((event) => redactEvent({ event, hidesText, marker, read })),
    }),
    ...(hidesModels && { models: [marker] }),
    ...(derivedText !== undefined && { derivedText: marker }),
  };
}
