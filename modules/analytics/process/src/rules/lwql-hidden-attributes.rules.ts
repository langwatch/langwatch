/**
 * LangWatchQL analytics SQL: withholding the custom attributes a data-privacy rule restricts from
 * the caller. A string map loses the matching entries; a column holding a whole attribute record,
 * or a copy of one attribute, is withheld like captured content.
 * @see specs/lwql/restricted-attributes.feature
 */
import { compileAttributePattern } from "@langwatch/data-privacy-contract";

import type {
  LangWatchQLViewColumn,
  LangWatchQLViewDefinition,
} from "../services/langwatch-ql-catalog-shapes.service.ts";
import type { SqlAstNode } from "./langwatch-ql-parser.rules.ts";
import { clickHouseLiteral } from "./langwatch-ql-sql-literal.rules.ts";
import { regexLiteral } from "./lwql-content-gating.rules.ts";
import { collectNodes } from "./lwql-dedup-floor.rules.ts";

/** What a refusal names as missing for a column withheld by an attribute rule. */
export const ATTRIBUTE_GATE = "attributes";

/** Every string map the views publish holds attributes by key. */
const ATTRIBUTE_MAP_TYPE = "Map(String, String)";

/** Columns holding attributes in one text, which cannot lose a single key: withheld whole. */
const ATTRIBUTE_RECORD_COLUMNS: ReadonlySet<string> = new Set([
  "AttributesJson",
  "AttributesFlatJson",
  "ResourceAttributesJson",
  "ResourceAttributesFlatJson",
  "ScopeAttributesJson",
  "PointAttributesJson",
  // A whole log record, a stored event, a queued message, a correction to a trace, and an
  // evaluator's inputs.
  "CanonicalPayload",
  "EventPayload",
  "Payload",
  // The metadata a gateway request carried, and a security event as it was sent.
  "Metadata",
  "RawOcsfJson",
  "Patch",
  "CapturedInputs",
]);

/** Columns copied out of one attribute at write time, and the keys each is copied from. */
const COPIED_ATTRIBUTE_KEYS: Readonly<Record<string, readonly string[]>> = {
  MetadataOutputAction: ["metadata.output_action"],
  MetadataOutcome: ["metadata.outcome"],
  MetadataSentToReview: ["metadata.sent_to_review"],
  MetadataDocumentType: ["metadata.document_type"],
  MetadataFlow: ["metadata.flow"],
  MetadataLanguage: ["metadata.language"],
  MetadataSegment: ["metadata.segment"],
  MetadataTeam: ["metadata.team"],
  MetadataTopic: ["metadata.topic"],
  MetadataOutcomeReason: ["metadata.outcome_reason"],
  MetadataPromptVersion: ["metadata.prompt_version"],
  MetadataEnvironment: ["metadata.environment", "metadata.env"],
  AppVersion: ["service.version", "metadata.version", "metadata.app_version"],
  DeploymentEnvironment: ["deployment.environment", "deployment.environment.name"],
};

/** Whether a pattern hides `key`: it matches the key, or a record the key is nested in. */
export function isAttributeHidden({
  key,
  hiddenAttributes,
}: {
  key: string;
  hiddenAttributes: readonly string[];
}): boolean {
  const parts = key.split(".");
  const paths = parts.map((_, index) => parts.slice(0, index + 1).join("."));
  return hiddenAttributes
    .map(compileAttributePattern)
    .some((regex) => paths.some((path) => regex.test(path)));
}

/** Whether a caller with these hidden attributes may not name the column at all. */
export function isAttributeColumnWithheld({
  column,
  hiddenAttributes,
}: {
  column: LangWatchQLViewColumn;
  hiddenAttributes: readonly string[];
}): boolean {
  if (hiddenAttributes.length === 0) return false;
  if (ATTRIBUTE_RECORD_COLUMNS.has(column.name)) return true;
  const keys = COPIED_ATTRIBUTE_KEYS[column.name] ?? [];
  return keys.some((key) => isAttributeHidden({ key, hiddenAttributes }));
}

/** The keys the patterns match, and every key nested under one, as one RE2 pattern. */
function hiddenKeyPattern(hiddenAttributes: readonly string[]): string {
  const sources = hiddenAttributes.map((pattern) =>
    pattern.split("*").map(regexLiteral).join(".*"),
  );
  return `^(?:${sources.join("|")})(?:\\.|$)`;
}

/** Text a JSON object writes unescaped, so its presence can be looked for in the raw value. */
const PLAIN_JSON_TEXT = /^[\w -]+$/;

/**
 * Whether `pattern` can match a key inside the JSON object an attribute `k` holds, as SQL: the
 * trace view reads such an object as nested attributes, so its keys are hidden the same way.
 */
function nestedMatchSql(pattern: string): string[] {
  const [head = "", ...rest] = pattern.split("*");
  const isWildcard = rest.length > 0;
  if (!isWildcard && !pattern.includes(".")) return [];
  const path = "concat(k, '.')";
  const under = `startsWith(${clickHouseLiteral(head)}, ${path})`;
  const reaches = isWildcard
    ? `(${under} OR startsWith(${path}, ${clickHouseLiteral(head)}))`
    : under;
  const lastLiteral = [head, ...rest].findLast((part) => part !== "") ?? "";
  const lastKey = lastLiteral.split(".").at(-1) ?? "";
  if (!PLAIN_JSON_TEXT.test(lastKey)) return [reaches];
  return [`(${reaches} AND position(v, ${clickHouseLiteral(lastKey)}) > 0)`];
}

/** A map column without the entries the patterns hide, as ClickHouse SQL. */
function filteredMapSql({
  column,
  hiddenAttributes,
}: {
  column: string;
  hiddenAttributes: readonly string[];
}): string {
  const nested = hiddenAttributes.flatMap(nestedMatchSql);
  const kept = [
    `NOT match(k, ${clickHouseLiteral(hiddenKeyPattern(hiddenAttributes))})`,
    ...(nested.length === 0
      ? []
      : [`NOT (startsWith(trimLeft(v), '{') AND (${nested.join(" OR ")}))`]),
  ];
  return `mapFilter((k, v) -> ${kept.join(" AND ")}, ${column})`;
}

/** Every part of every column name the statement writes, lowercased. */
function writtenNameParts(statements: readonly SqlAstNode[]): ReadonlySet<string> {
  return new Set(
    collectNodes(statements, (node) => node.type === "Identifier").flatMap(({ name }) =>
      typeof name === "string" ? name.toLowerCase().split(".") : [],
    ),
  );
}

/**
 * Per view, the `REPLACE` that reads each attribute map the statement names without its hidden
 * entries. Empty for a view whose maps it never names: a caller with hidden attributes cannot use
 * a wildcard, so a map is read by name only, and any other statement is sent as written.
 */
export function attributeReplacements({
  statements,
  views,
  hiddenAttributes,
}: {
  statements: readonly SqlAstNode[];
  views: readonly LangWatchQLViewDefinition[];
  hiddenAttributes: readonly string[];
}): ReadonlyMap<LangWatchQLViewDefinition, string> {
  if (hiddenAttributes.length === 0) return new Map();
  const written = writtenNameParts(statements);
  return new Map(
    views.flatMap((view) => {
      const maps = view.columns.filter(
        ({ name, type }) => type === ATTRIBUTE_MAP_TYPE && written.has(name.toLowerCase()),
      );
      if (maps.length === 0) return [];
      const replaced = maps.map(
        ({ name }) => `${filteredMapSql({ column: name, hiddenAttributes })} AS ${name}`,
      );
      return [[view, ` REPLACE(${replaced.join(", ")})`] as const];
    }),
  );
}
