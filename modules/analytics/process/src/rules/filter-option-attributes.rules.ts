/**
 * Which attribute the options of a dashboard filter picker are read from, so a picker offers
 * nothing of an attribute a data-privacy rule restricts from the reader.
 * @see specs/lwql/restricted-attributes.feature
 */
import type { AnalyticsFilterOption, FilterField } from "@langwatch/analytics-contract";

import {
  isAttributeHidden,
  isAttributeOrSourceHidden,
  isNestedValueHidden,
} from "./lwql-hidden-attributes.rules.ts";

type PickerRequest = Readonly<{
  field: string;
  key?: string | undefined;
  subkey?: string | undefined;
}>;

/** The attribute each picker of one attribute's values reads. */
const FIELD_ATTRIBUTES: ReadonlyMap<string, readonly string[]> = new Map<
  FilterField,
  readonly string[]
>([
  ["metadata.user_id", ["langwatch.user_id"]],
  ["metadata.thread_id", ["gen_ai.conversation.id"]],
  ["metadata.customer_id", ["langwatch.customer_id"]],
  ["metadata.labels", ["langwatch.labels", "metadata.labels"]],
  ["metadata.prompt_ids", ["langwatch.prompt_ids"]],
  ["traces.origin", ["langwatch.origin"]],
  ["spans.type", ["langwatch.span.type"]],
  ["spans.model", ["metadata.model"]],
  ["events.event_type", ["event.type"]],
]);

/** The pickers that offer attribute names, and the record each strips off the name. */
const KEY_FIELD_RECORDS: ReadonlyMap<string, string> = new Map<FilterField, string>([
  ["metadata.key", ""],
  ["events.metrics.key", "event.metrics."],
  ["events.event_details.key", "event.details."],
]);

/** The picker sends a key's dots as middle dots. */
const attributeKeyOf = (key: string): string => key.replaceAll("·", ".");

function attributesRead({ field, key, subkey }: PickerRequest): readonly string[] {
  if (field === "metadata.value") return key ? [attributeKeyOf(key)] : [];
  if (field === "events.metrics.value") return [`event.metrics.${attributeKeyOf(subkey ?? "")}`];
  return FIELD_ATTRIBUTES.get(field) ?? [];
}

/** Whether the picker reads an attribute at all: only then do the reader's rules matter. */
export function readsAttributes(request: PickerRequest): boolean {
  return attributesRead(request).length > 0 || KEY_FIELD_RECORDS.has(request.field);
}

/** Whether every option of the picker is a value of an attribute restricted from the reader. */
export function isPickerHidden({
  request,
  hiddenAttributes,
}: {
  request: PickerRequest;
  hiddenAttributes: readonly string[];
}): boolean {
  return isAttributeOrSourceHidden({ attributes: attributesRead(request), hiddenAttributes });
}

/** The options without the names of restricted attributes, or the JSON values that hold one. */
export function visibleOptions({
  request,
  options,
  hiddenAttributes,
}: {
  request: PickerRequest;
  options: readonly AnalyticsFilterOption[];
  hiddenAttributes: readonly string[];
}): AnalyticsFilterOption[] {
  const record = KEY_FIELD_RECORDS.get(request.field);
  if (record !== undefined) {
    return options.filter(
      ({ field }) =>
        !isAttributeHidden({ key: `${record}${attributeKeyOf(field)}`, hiddenAttributes }),
    );
  }
  const key = request.field === "metadata.value" ? attributeKeyOf(request.key ?? "") : undefined;
  if (key === undefined) return [...options];
  return options.filter(
    ({ field }) => !isNestedValueHidden({ key, value: field, hiddenAttributes }),
  );
}
