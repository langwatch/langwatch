/**
 * Which stored attributes one attribute rule covers: a value is stored under several names, and a
 * rule that names one of them holds for all.
 */

import { ATTR_KEYS } from "@langwatch/span-normalisation";

import { copiedTraceAttributes, traceAttributeSources } from "./trace-attribute-accumulation.ts";

/** The records a custom metadata key is stored in; the same key in each is one metadata key. */
const METADATA_RECORDS = ["metadata", "langwatch.metadata", "ai.telemetry.metadata"] as const;

/** Whose trace it is and its labels: every stored name of one of these holds the same value. */
const IDENTITY_NAMES: readonly (readonly string[])[] = [
  [
    ATTR_KEYS.GEN_AI_CONVERSATION_ID,
    ATTR_KEYS.OPENINFERENCE_SESSION_ID,
    "langgraph.thread_id",
    ...traceAttributeSources({ attribute: ATTR_KEYS.GEN_AI_CONVERSATION_ID }),
  ],
  [
    "langwatch.user_id",
    ATTR_KEYS.OPENINFERENCE_USER_ID,
    ...traceAttributeSources({ attribute: "langwatch.user_id" }),
  ],
  ["langwatch.customer_id", ...traceAttributeSources({ attribute: "langwatch.customer_id" })],
  [
    ATTR_KEYS.LANGWATCH_LABELS,
    "metadata.labels",
    ...traceAttributeSources({ attribute: ATTR_KEYS.LANGWATCH_LABELS }),
  ],
];

/** The pattern under each metadata record's name, when it starts with one of them. */
function metadataSpellings(pattern: string): string[] {
  const record = METADATA_RECORDS.find(
    (name) => pattern === name || pattern.startsWith(`${name}.`),
  );
  if (record === undefined) return [pattern];
  return METADATA_RECORDS.map((name) => `${name}${pattern.slice(record.length)}`);
}

/**
 * The pattern, plus a pattern for every other name the values it matches are stored under.
 * `compile` is the data privacy contract's reading of a pattern.
 */
export function attributePatternsCovered({
  pattern,
  compile,
}: {
  pattern: string;
  compile: (pattern: string) => RegExp;
}): string[] {
  const spellings = metadataSpellings(pattern);
  const compiled = spellings.map(compile);
  const isCovered = (attribute: string) => {
    const parts = attribute.split(".");
    const paths = parts.map((_, index) => parts.slice(0, index + 1).join("."));
    return compiled.some((regex) => paths.some((path) => regex.test(path)));
  };
  const others = [
    ...IDENTITY_NAMES.filter((names) => names.some(isCovered)).flat(),
    ...copiedTraceAttributes().filter((attribute) =>
      traceAttributeSources({ attribute }).some(isCovered),
    ),
  ];

  return [
    ...new Set([pattern, ...spellings, ...others.filter((name) => !compiled[0]?.test(name))]),
  ];
}
