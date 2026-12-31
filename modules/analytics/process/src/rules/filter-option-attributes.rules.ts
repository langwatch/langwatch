/**
 * Which attribute the options of a dashboard filter picker are read from, so a picker offers
 * nothing of an attribute a data-privacy rule restricts from the reader.
 * @see specs/lwql/restricted-attributes.feature
 */
import type { AnalyticsFilterOption } from "@langwatch/analytics-contract";
import { filterFieldAttributes, isAttributeNameFilter } from "@langwatch/trace-contract";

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

/** Whether the picker reads an attribute at all: only then do the reader's rules matter. */
export function readsAttributes(request: PickerRequest): boolean {
  return filterFieldAttributes(request).length > 0 || isAttributeNameFilter(request.field);
}

/** Whether every option of the picker is a value of an attribute restricted from the reader. */
export function isPickerHidden({
  request,
  hiddenAttributes,
}: {
  request: PickerRequest;
  hiddenAttributes: readonly string[];
}): boolean {
  return isAttributeOrSourceHidden({
    attributes: filterFieldAttributes(request),
    hiddenAttributes,
  });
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
  if (isAttributeNameFilter(request.field)) {
    return options.filter(({ field: name }) =>
      filterFieldAttributes({ field: request.field, names: [name] }).every(
        (key) => !isAttributeHidden({ key, hiddenAttributes }),
      ),
    );
  }
  if (request.field !== "metadata.value") return [...options];
  const names = filterFieldAttributes(request);
  return options.filter(({ field: value }) =>
    names.every((key) => !isNestedValueHidden({ key, value, hiddenAttributes })),
  );
}
