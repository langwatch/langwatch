/**
 * Which attribute each trace search field, facet and suggestion is read from, so none of them
 * answers by an attribute a data-privacy rule restricts from the reader.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { createAttributeNameMatcher, patternReachesInside } from "@langwatch/data-privacy-contract";
import {
  type CustomersAndLabelsResult,
  type DistinctFieldNamesResult,
  EVENT_TYPE_ATTRIBUTE,
  filterAttributeReads,
  type Protections,
  type TraceEventRollup,
  DataPrivacyRulesUnavailableError,
  TraceAttributeValuesWithheldError,
} from "@langwatch/trace-contract";

import type { KnownField } from "../features/query/rules/trace-query-fields.rules.ts";
import { createAttributeRedactor } from "./trace-attribute-redaction.rules.ts";

export const PROMPT_ATTRIBUTES = [
  "langwatch.prompt.id",
  "langwatch.prompt.handle",
  "langwatch.prompt.selected.id",
];
export const PROMPT_VERSION_ATTRIBUTES = [...PROMPT_ATTRIBUTES, "langwatch.prompt.version.number"];
export const CONVERSATION_ATTRIBUTE = "gen_ai.conversation.id";
const SCENARIO_RUN_ATTRIBUTES = ["scenario.run_id"];
export const VENDOR_ATTRIBUTES = ["gen_ai.provider.name", "gen_ai.system"];
export const TOOL_NAME_ATTRIBUTES = ["gen_ai.tool.name", "tool_name", "tool.name"];
export const AGENT_NAME_ATTRIBUTES = ["gen_ai.agent.name", "gen_ai.agent.id", "agent.name"];

/** The search fields that hold one attribute's values; a facet is named as its field is. */
const FIELD_ATTRIBUTES: ReadonlyMap<string, readonly string[]> = new Map<
  KnownField,
  readonly string[]
>([
  ["user", ["langwatch.user_id"]],
  ["conversation", [CONVERSATION_ATTRIBUTE]],
  ["customer", ["langwatch.customer_id"]],
  ["label", ["langwatch.labels"]],
  ["model", ["metadata.model"]],
  ["service", ["service.name"]],
  ["origin", ["langwatch.origin"]],
  ["prompt", ["langwatch.prompt_ids"]],
  ["selectedPrompt", PROMPT_ATTRIBUTES],
  ["lastUsedPrompt", PROMPT_ATTRIBUTES],
  ["promptVersion", PROMPT_VERSION_ATTRIBUTES],
  ["event", [EVENT_TYPE_ATTRIBUTE]],
  // Asked only as `has:feedback`: whether an event of the feedback type is there.
  ["feedback", [EVENT_TYPE_ATTRIBUTE]],
  ["spanType", ["langwatch.span.type"]],
  ["rootSpanType", ["langwatch.span.type"]],
  ["scenarioRun", SCENARIO_RUN_ATTRIBUTES],
  ["scenario", SCENARIO_RUN_ATTRIBUTES],
  ["scenarioSet", SCENARIO_RUN_ATTRIBUTES],
  ["scenarioBatch", SCENARIO_RUN_ATTRIBUTES],
  ["scenarioVerdict", SCENARIO_RUN_ATTRIBUTES],
  ["scenarioStatus", SCENARIO_RUN_ATTRIBUTES],
]);

/** What a legacy search groups by, as the filter on the same attribute is named. */
const GROUP_FIELDS: ReadonlyMap<string, string> = new Map([
  ["user_id", "langwatch.user_id"],
  ["thread_id", CONVERSATION_ATTRIBUTE],
]);

type AttributeRules = Pick<Protections, "hiddenAttributes" | "policyUnresolved">;

/** The attribute rules of a read that carries its protections untyped, every field optional. */
function attributeRulesOf(protections: unknown): AttributeRules {
  return typeof protections === "object" && protections !== null ? protections : {};
}

/** Whether a rule hides an attribute from the viewer, or a record the attribute is nested in. */
export function restrictedAttributeMatcher(protections: AttributeRules): (key: string) => boolean {
  return createAttributeNameMatcher(
    (protections.hiddenAttributes ?? []).map((rule) => rule.pattern),
  );
}

/** A record's attributes without those a rule hides, or the hidden keys inside one's JSON text. */
export function withoutRestrictedAttributes<T extends Record<string, unknown>>({
  attributes,
  protections,
}: {
  attributes: T;
  protections: AttributeRules;
}): T {
  if (!protections.hiddenAttributes?.length) return attributes;
  const isRestricted = restrictedAttributeMatcher(protections);
  const shown = Object.entries(attributes).filter(([key]) => !isRestricted(key));
  const redact = createAttributeRedactor({ hidden: protections.hiddenAttributes });
  return redact(Object.fromEntries(shown)) as T;
}

/** Whether a value of an attribute holds a key a rule hides inside its JSON text. */
export function restrictedValueMatcher(
  protections: AttributeRules,
): (read: { attribute: string; value: string }) => boolean {
  const redact = createAttributeRedactor({ hidden: protections.hiddenAttributes });
  return ({ attribute, value }) => {
    const record = { [attribute]: value };
    return redact(record) !== record;
  };
}

/** A search that can match the inside of a JSON object, not only the start of plain text. */
const REACHES_INSIDE_JSON = /^[\s{%_]/;

/** Whether a search of an attribute's values could tell a key a rule hides inside one of them. */
export function searchTellsHiddenKey({
  attribute,
  search,
  protections,
}: {
  attribute: string;
  search: string;
  protections: AttributeRules;
}): boolean {
  if (!REACHES_INSIDE_JSON.test(search)) return false;
  return (protections.hiddenAttributes ?? []).some(({ pattern }) =>
    patternReachesInside({ pattern, attribute }),
  );
}

/** Whether a search field, or a facet of the same name, holds an attribute hidden by a rule. */
export function restrictedFieldMatcher(protections: AttributeRules): (field: string) => boolean {
  const isRestricted = restrictedAttributeMatcher(protections);
  return (field) => (FIELD_ATTRIBUTES.get(field) ?? []).some(isRestricted);
}

/** Refuses a restricted field: by a rule, or for now while the rules cannot be read. */
export function refuseWithheldValues({
  field,
  protections,
}: {
  field: string;
  protections: Pick<Protections, "policyUnresolved">;
}): never {
  if (protections.policyUnresolved) throw new DataPrivacyRulesUnavailableError();
  throw new TraceAttributeValuesWithheldError(field);
}

/**
 * A matcher of hidden names for a search: while the rules cannot be read a match is refused for
 * now, since "matches nothing" would answer as if a rule had said so.
 */
export function refusingWhileUnreadable({
  isHidden,
  protections,
}: {
  isHidden: (name: string) => boolean;
  protections: Pick<Protections, "policyUnresolved">;
}): (name: string) => boolean {
  if (!protections.policyUnresolved) return isHidden;
  return (name) => {
    if (isHidden(name)) throw new DataPrivacyRulesUnavailableError();
    return false;
  };
}

/**
 * An event's name as the viewer may read it. A tracked event is named by its `event.type`, so the
 * rule on that attribute hides its name too.
 */
export function shownEventName<T extends string | undefined>({
  name,
  attributes,
  protections,
}: {
  name: T;
  attributes?: Readonly<Record<string, unknown>> | undefined;
  protections: AttributeRules;
}): T | string {
  if (name === undefined || attributes?.[EVENT_TYPE_ATTRIBUTE] !== name) return name;
  const redact = createAttributeRedactor({ hidden: protections.hiddenAttributes });
  return String(redact({ [EVENT_TYPE_ATTRIBUTE]: name })[EVENT_TYPE_ATTRIBUTE]);
}

/** Each trace's events by name, or their count alone when a rule hides what events are named by. */
export function visibleEventRollups({
  rollups,
  protections,
}: {
  rollups: Record<string, TraceEventRollup>;
  protections: AttributeRules;
}): Record<string, TraceEventRollup> {
  if (!restrictedFieldMatcher(protections)("event")) return rollups;
  return Object.fromEntries(
    Object.entries(rollups).map(([traceId, rollup]) => [
      traceId,
      { ...rollup, names: [], distinctCount: 0 },
    ]),
  );
}

/** Refuses a legacy search narrowed or grouped by an attribute restricted from the viewer. */
export function refuseRestrictedFilters({
  query,
  protections,
}: {
  query: { filters?: unknown; groupBy?: string | undefined };
  protections: unknown;
}): void {
  const rules = attributeRulesOf(protections);
  if (!rules.hiddenAttributes?.length) return;
  const isRestricted = restrictedAttributeMatcher(rules);
  const holdsRestricted = restrictedValueMatcher(rules);
  const grouped = GROUP_FIELDS.get(query.groupBy ?? "");
  if (query.groupBy && grouped && isRestricted(grouped)) {
    refuseWithheldValues({ field: query.groupBy, protections: rules });
  }
  const refused = filterAttributeReads(query.filters).find(({ attribute, value }) => {
    if (isRestricted(attribute)) return true;
    return value !== undefined && holdsRestricted({ attribute, value });
  });
  if (refused) refuseWithheldValues({ field: refused.field, protections: rules });
}

/** Refuses a read that finds or lists traces by their conversation, when a rule hides it. */
export function refuseRestrictedConversation(protections: unknown): void {
  const rules = attributeRulesOf(protections);
  if (restrictedAttributeMatcher(rules)(CONVERSATION_ATTRIBUTE)) {
    refuseWithheldValues({ field: "conversation", protections: rules });
  }
}

/** The customers and labels the filters offer, without those a rule hides. */
export function visibleCustomersAndLabels({
  result,
  protections,
}: {
  result: CustomersAndLabelsResult;
  protections: AttributeRules;
}): CustomersAndLabelsResult {
  const isRestricted = restrictedFieldMatcher(protections);
  return {
    ...result,
    ...(isRestricted("customer") && { customers: [] }),
    ...(isRestricted("label") && { labels: [] }),
  };
}

/** The field names the project has produced, without the metadata keys a rule hides. */
export function visibleFieldNames({
  result,
  protections,
}: {
  result: DistinctFieldNamesResult;
  protections: AttributeRules;
}): DistinctFieldNamesResult {
  const isRestricted = restrictedAttributeMatcher(protections);
  const metadataKeys = result.metadataKeys.filter(({ key }) => !isRestricted(key));
  return { ...result, metadataKeys };
}
