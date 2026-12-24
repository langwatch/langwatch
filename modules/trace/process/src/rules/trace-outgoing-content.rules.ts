import { CONTENT_KEY_CATALOG } from "@langwatch/data-privacy-contract";
import {
  canReadCapturedContent,
  RESERVED_INPUT_MEDIA_REFS,
  RESERVED_OUTPUT_MEDIA_REFS,
  reservedTraceMetadataSchema,
  traceAttributeSources,
  type Protections,
  type TraceOutgoingContent,
} from "@langwatch/trace-contract";

import {
  FALLBACK_ATTRIBUTE_MAPPINGS,
  RESERVED_ATTRIBUTE_MAPPINGS,
} from "../features/legacy/rules/legacy-summary-attributes.rules.ts";
import {
  collectTraceRedactions,
  redactObject,
} from "../features/read/rules/trace-read-redaction.rules.ts";
import {
  createAttributeRedactor,
  hiddenContentCategoryRules,
} from "./trace-attribute-redaction.rules.ts";

const REDACTED = "[REDACTED]";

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

/** Whether tool calls or system instructions are hidden, which any captured text may hold. */
function hidesConversationParts({ contentCategories }: Protections): boolean {
  return contentCategories?.tools.canSee === false || contentCategories?.system.canSee === false;
}

/** What the app redacts from the side it shows, which may quote the one that is hidden. */
function hiddenSideRedactions({
  content: { input, output },
  protections,
}: {
  content: TraceOutgoingContent;
  protections: Protections;
}): Set<string> {
  return collectTraceRedactions(
    {
      ...(input ? { input: { value: input } } : {}),
      ...(output ? { output: { value: output } } : {}),
    },
    protections,
  );
}

/** An input or output without its quotes of the hidden side, or the marker when it is hidden. */
function renderText({
  stored,
  canSee,
  redactions,
}: {
  stored: string | null | undefined;
  canSee: boolean | null | undefined;
  redactions: Set<string>;
}): string | null {
  if (!stored) return stored ?? null;
  return canSee === true ? redactObject(stored, redactions) : REDACTED;
}

/** The media references to drop: their file URLs open the hidden content on their own. */
function hiddenMediaRefs(protections: Protections): Set<string> {
  return new Set([
    ...(protections.canSeeCapturedInput === true ? [] : [RESERVED_INPUT_MEDIA_REFS]),
    ...(protections.canSeeCapturedOutput === true ? [] : [RESERVED_OUTPUT_MEDIA_REFS]),
  ]);
}

/** Whether a metadata field is LangWatch's own fact about the trace, not the caller's content. */
function isOwnMetadata({ key, value }: { key: string; value: unknown }): boolean {
  const isObject = typeof value === "object" && value !== null && !Array.isArray(value);
  return OWN_METADATA_KEYS.has(key) && !isObject;
}

/** Metadata with every custom field behind one entry: the caller's names can be content too. */
function hideCustomMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const shown: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (value === null || value === undefined) {
      if (DOCUMENTED_METADATA_KEYS.has(key)) shown[key] = value;
    } else if (isOwnMetadata({ key, value })) {
      shown[key] = value;
    } else if (DOCUMENTED_METADATA_KEYS.has(key)) {
      // A list field stays a list to every reader.
      shown[key] = Array.isArray(value) ? [REDACTED] : REDACTED;
    } else {
      shown[REDACTED] = REDACTED;
    }
  }

  return shown;
}

/** A custom value with its quotes removed; a string that quotes nothing stays byte for byte. */
function redactQuotes(value: unknown, redactions: Set<string>): unknown {
  if (Array.isArray(value)) return value.map((item) => redactQuotes(item, redactions));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactQuotes(item, redactions)]),
    );
  }
  if (typeof value !== "string") return value;
  const shown = redactObject(value, redactions);
  return shown.includes(REDACTED) ? shown : value;
}

/**
 * The metadata without hidden media or attributes, custom fields without their quotes of a hidden
 * side. Quotes go first: a rule's placeholder may share a word with the hidden text.
 */
function redactMetadata({
  metadata,
  protections,
  redactions,
  read,
}: {
  metadata: Record<string, unknown>;
  protections: Protections;
  redactions: Set<string>;
  read: ReadAttribute;
}): Record<string, unknown> {
  const droppedKeys = hiddenMediaRefs(protections);
  const shown = Object.fromEntries(
    Object.entries(metadata)
      .filter(([key]) => !droppedKeys.has(key))
      .map(([key, value]) => {
        const unquoted = isOwnMetadata({ key, value }) ? value : redactQuotes(value, redactions);
        return [key, read(attributeNamesOf(key), unquoted)];
      }),
  );

  return hidesConversationParts(protections) ? hideCustomMetadata(shown) : shown;
}

/**
 * An event as its `event.*` attribute rules leave it; a hidden metric is left out. A hidden input
 * or output hides every detail whole: a comment may quote any part of it.
 */
function redactEvent({
  event,
  protections,
  read,
}: {
  event: TrackedEvent;
  protections: Protections;
  read: ReadAttribute;
}): TrackedEvent {
  const showsDetails = canReadCapturedContent(protections);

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
        String(read([`event.details.${key}`], showsDetails ? value : REDACTED)),
      ]),
    ),
  };
}

/**
 * The protections a message is written under. No list of shapes tells a tool call or an
 * instruction in captured text for certain, so hiding either one hides input and output whole.
 */
function outgoingProtections(protections: Protections): Protections {
  return hidesConversationParts(protections)
    ? { ...protections, canSeeCapturedInput: false, canSeeCapturedOutput: false }
    : protections;
}

/**
 * A trace's text as `viewerProtections` let a message show it, with the redaction marker where a
 * field is hidden: a message has no lock icon to explain an empty line. The rest is unchanged.
 */
export function redactOutgoingContent<Content extends TraceOutgoingContent>({
  content,
  protections: viewerProtections,
}: {
  content: Content;
  protections: Protections;
}): Content {
  const protections = outgoingProtections(viewerProtections);
  const hidden = [
    ...(protections.hiddenAttributes ?? []),
    ...hiddenContentCategoryRules({ protections, contentKeyCatalog: CONTENT_KEY_CATALOG }),
  ];
  // Costs are left out: an unknown reader never sees them, so they would hide every project's text.
  if (hidden.length === 0 && canReadCapturedContent(protections)) return content;

  const { input, output, metadata, attributes, trackedEvents, models, derivedText } = content;
  const redactions = hiddenSideRedactions({ content, protections });
  const redact = createAttributeRedactor({ hidden });
  const read: ReadAttribute = (names, value) =>
    names.flatMap(pathsTo).reduce((shown, path) => redact({ [path]: shown })[path], value);
  const hidesModels = !!models?.length && read(MODEL_ATTRIBUTE_NAMES, models) !== models;

  return {
    ...content,
    input: renderText({ stored: input, canSee: protections.canSeeCapturedInput, redactions }),
    output: renderText({ stored: output, canSee: protections.canSeeCapturedOutput, redactions }),
    ...(metadata ? { metadata: redactMetadata({ metadata, protections, redactions, read }) } : {}),
    ...(attributes
      ? {
          attributes: Object.fromEntries(
            Object.entries(attributes).map(([key, value]) => [
              key,
              read(attributeNamesOf(key), value),
            ]),
          ),
        }
      : {}),
    ...(trackedEvents
      ? {
          trackedEvents: trackedEvents.map((event) => redactEvent({ event, protections, read })),
        }
      : {}),
    ...(hidesModels ? { models: [REDACTED] } : {}),
    ...(derivedText === undefined ? {} : { derivedText: REDACTED }),
  };
}
