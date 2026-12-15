/**
 * The form behind a column filter, in the header funnel and in a chip: contains text, one-click
 * picks and Remove. Apply is explicit, because each change scans the whole dataset.
 */
import { DATASET_COLUMN_FILTER_VALUE_MAX } from "@langwatch/dataset-contract";
import { Button, HStack, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { type FormEvent, type Ref, useState } from "react";

import type { ColumnFilter } from "../../../../model/dataset-column-filters.ts";
import {
  EMPTY_VALUE_LABEL,
  FILTER_LIMIT_MESSAGE,
  SEEN_VALUES_HEADING,
} from "../../../../model/dataset-editor-copy.ts";

export type FilterFormProps = {
  column: string;
  filter: ColumnFilter | undefined;
  /** One-click values from rows read so far; none for a free-text column. */
  offered: readonly string[];
  disabled: boolean;
  /** The read takes no more filters, so a filter on a column without one cannot be added. */
  isLimitReached: boolean;
  onApply: (filter: ColumnFilter) => void;
  onRemove: () => void;
};

export function ColumnFilterForm({
  column,
  filter,
  offered,
  disabled,
  isLimitReached,
  onApply,
  onRemove,
  onDone,
  inputRef,
}: FilterFormProps & { onDone: () => void; inputRef?: Ref<HTMLInputElement> }) {
  const cannotApply = disabled || isLimitReached;
  const [text, setText] = useState(filter?.operator === "contains" ? filter.value : "");
  const apply = (next: ColumnFilter) => {
    onApply(next);
    onDone();
  };
  const isActive = (value: string) => filter?.operator === "is" && filter.value === value;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (cannotApply) return;
    // A blank box changes nothing; Remove filter is the way out of an active filter.
    if (text.trim() === "" && filter?.operator !== "contains") {
      onDone();
      return;
    }
    apply({ column, operator: "contains", value: text });
  };

  return (
    <VStack align="stretch" gap={2} as="form" onSubmit={submit}>
      <Text textStyle="label">{column}</Text>
      <HStack gap={1}>
        <Input
          ref={inputRef}
          size="sm"
          aria-label={`${column} contains`}
          placeholder="Contains"
          maxLength={DATASET_COLUMN_FILTER_VALUE_MAX}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button type="submit" size="sm" disabled={cannotApply}>
          Apply
        </Button>
      </HStack>
      {isLimitReached && (
        <Text textStyle="caption" color="fg.muted">
          {FILTER_LIMIT_MESSAGE}
        </Text>
      )}
      {offered.length > 0 && (
        <VStack align="stretch" gap={1}>
          <Text textStyle="caption" color="fg.muted">
            {SEEN_VALUES_HEADING}
          </Text>
          <HStack gap={1} wrap="wrap">
            {offered.map((value) => (
              <Button
                key={value}
                type="button"
                size="xs"
                variant={isActive(value) ? "solid" : "outline"}
                aria-pressed={isActive(value)}
                disabled={cannotApply}
                onClick={() => apply({ column, operator: "is", value })}
              >
                {value === "" ? EMPTY_VALUE_LABEL : value}
              </Button>
            ))}
          </HStack>
        </VStack>
      )}
      {filter && (
        <Button
          type="button"
          size="xs"
          variant="plain"
          alignSelf="start"
          disabled={disabled}
          onClick={() => {
            onRemove();
            onDone();
          }}
        >
          Remove filter
        </Button>
      )}
    </VStack>
  );
}
