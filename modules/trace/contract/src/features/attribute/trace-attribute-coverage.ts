/**
 * Which stored attributes one attribute rule covers: a value is stored under several names, and a
 * rule that names one of them holds for all.
 */

import { ATTR_KEYS } from "@langwatch/span-normalisation";

import { copiedTraceAttributes, traceAttributeSources } from "./trace-attribute-accumulation.ts";

/** The records a custom metadata key is stored in; the same key in each is one metadata key. */
const METADATA_RECORDS = [
  "metadata",
  "langwatch.metadata",
  "ai.telemetry.metadata",
  "ai.settings.context",
] as const;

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

/** The names nested in a record that a pattern matches, as patterns without the record's name. */
function patternsWithin({ pattern, record }: { pattern: string; record: string }): string[] {
  let rests = [pattern];
  for (const character of `${record}.`) {
    rests = rests.flatMap((rest) => {
      const wildcards = /^\**/.exec(rest)?.[0].length ?? 0;
      const next = rest[wildcards] === character ? [rest.slice(wildcards + 1)] : [];
      return wildcards > 0 ? [rest, ...next] : next;
    });
  }
  return [...new Set(rests)].filter((rest) => rest !== "");
}

/** Whether one of the patterns matches the attribute, or a record the attribute is nested in. */
const isNamedBy = ({ attribute, regexes }: { attribute: string; regexes: readonly RegExp[] }) => {
  const parts = attribute.split(".");
  const paths = parts.map((_, index) => parts.slice(0, index + 1).join("."));
  return regexes.some((regex) => paths.some((path) => regex.test(path)));
};

/** What a pattern matches of custom metadata, under the name of each record that stores it. */
function metadataSpellings({ pattern, regex }: { pattern: string; regex: RegExp }): string[] {
  const isWholeRecord = METADATA_RECORDS.some((record) =>
    isNamedBy({ attribute: record, regexes: [regex] }),
  );
  const keys = METADATA_RECORDS.flatMap((record) => patternsWithin({ pattern, record }));
  return [
    ...(isWholeRecord ? METADATA_RECORDS : []),
    ...METADATA_RECORDS.flatMap((record) => keys.map((key) => `${record}.${key}`)),
  ];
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
  const regex = compile(pattern);
  const spellings = metadataSpellings({ pattern, regex });
  const regexes = [regex, ...spellings.map(compile)];
  const isCovered = (attribute: string) => isNamedBy({ attribute, regexes });
  const others = [
    ...IDENTITY_NAMES.filter((names) => names.some(isCovered)).flat(),
    ...copiedTraceAttributes().filter((attribute) =>
      traceAttributeSources({ attribute }).some(isCovered),
    ),
  ].flatMap((name) => [name, ...metadataSpellings({ pattern: name, regex: compile(name) })]);

  return [...new Set([pattern, ...[...spellings, ...others].filter((name) => !regex.test(name))])];
}
