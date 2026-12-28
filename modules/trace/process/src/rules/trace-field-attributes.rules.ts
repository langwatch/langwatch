/**
 * Which attribute each trace search field, facet and suggestion is read from, so none of them
 * answers by an attribute a data-privacy rule restricts from the reader.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { createAttributeNameMatcher } from "@langwatch/data-privacy-contract";
import {
  type CustomersAndLabelsResult,
  type DistinctFieldNamesResult,
  filterAttributeReads,
  type Protections,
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
  ["spanType", ["langwatch.span.type"]],
  ["rootSpanType", ["langwatch.span.type"]],
  ["scenarioRun", ["scenario.run_id"]],
]);

/** What a legacy search groups by, as the filter on the same attribute is named. */
const GROUP_FIELDS: ReadonlyMap<string, string> = new Map([
  ["user_id", "langwatch.user_id"],
  ["thread_id", CONVERSATION_ATTRIBUTE],
]);

type AttributeRules = Pick<Protections, "hiddenAttributes">;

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

/** Whether a search field, or a facet of the same name, holds an attribute hidden by a rule. */
export function restrictedFieldMatcher(protections: AttributeRules): (field: string) => boolean {
  const isRestricted = restrictedAttributeMatcher(protections);
  return (field) => (FIELD_ATTRIBUTES.get(field) ?? []).some(isRestricted);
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
  const redact = createAttributeRedactor({ hidden: rules.hiddenAttributes });
  const holdsRestricted = (attribute: string, value: string) => {
    const record = { [attribute]: value };
    return redact(record) !== record;
  };
  const grouped = GROUP_FIELDS.get(query.groupBy ?? "");
  if (query.groupBy && grouped && isRestricted(grouped)) {
    throw new TraceAttributeValuesWithheldError(query.groupBy);
  }
  const refused = filterAttributeReads(query.filters).find(({ attribute, value }) => {
    if (isRestricted(attribute)) return true;
    return value !== undefined && holdsRestricted(attribute, value);
  });
  if (refused) throw new TraceAttributeValuesWithheldError(refused.field);
}

/** Refuses a read that finds or lists traces by their conversation, when a rule hides it. */
export function refuseRestrictedConversation(protections: unknown): void {
  const isRestricted = restrictedAttributeMatcher(attributeRulesOf(protections));
  if (isRestricted(CONVERSATION_ATTRIBUTE)) {
    throw new TraceAttributeValuesWithheldError("conversation");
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
