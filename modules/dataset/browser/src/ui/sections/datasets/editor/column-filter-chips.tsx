/**
 * One chip per column filter: the text reopens the form, the cross removes it.
 */
import { Popover } from "@langwatch/design-system/popover";
import { Box, Button, HStack, IconButton, Text } from "@langwatch/design-system/primitives";
import { X } from "lucide-react";
import { useRef, useState } from "react";

import { columnFilterLabel, type ColumnFilter } from "../../../../model/dataset-column-filters.ts";
import { ColumnFilterForm } from "./column-filter-form.tsx";

export function ColumnFilterChips({
  filters,
  hiddenColumns,
  disabled,
  offeredFor,
  onOpen,
  onApply,
  onRemove,
}: {
  filters: readonly ColumnFilter[];
  hiddenColumns: readonly string[];
  disabled: boolean;
  offeredFor: (column: string) => readonly string[];
  onOpen: () => void;
  onApply: (filter: ColumnFilter) => void;
  onRemove: (column: string) => void;
}) {
  return (
    <HStack gap={1} wrap="wrap" data-testid="dataset-column-filters">
      {filters.map((filter) => (
        <FilterChip
          key={filter.column}
          filter={filter}
          isHidden={hiddenColumns.includes(filter.column)}
          disabled={disabled}
          offered={offeredFor(filter.column)}
          onOpen={onOpen}
          onApply={onApply}
          onRemove={() => onRemove(filter.column)}
        />
      ))}
    </HStack>
  );
}

function FilterChip({
  filter,
  isHidden,
  disabled,
  offered,
  onOpen,
  onApply,
  onRemove,
}: {
  filter: ColumnFilter;
  isHidden: boolean;
  disabled: boolean;
  offered: readonly string[];
  onOpen: () => void;
  onApply: (filter: ColumnFilter) => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const label = columnFilterLabel({ filter, isHidden });
  return (
    <Box
      display="inline-flex"
      alignItems="center"
      maxWidth="min(320px, 100%)"
      minWidth={0}
      borderWidth="1px"
      borderColor="border.emphasized"
      borderRadius="full"
      bg="bg.subtle"
      textStyle="caption"
      data-testid="dataset-column-filter-chip"
    >
      <Popover.Root
        open={open}
        initialFocusEl={() => inputRef.current}
        lazyMount
        unmountOnExit
        onOpenChange={({ open: isOpen }) => {
          if (isOpen) onOpen();
          setOpen(isOpen);
        }}
        positioning={{ placement: "bottom-start" }}
      >
        <Popover.Trigger asChild>
          <Button
            type="button"
            size="2xs"
            variant="plain"
            paddingX={2}
            aria-label={`Edit filter ${label}`}
            title={label}
            minWidth={0}
            flexShrink={1}
          >
            <Text truncate>{label}</Text>
          </Button>
        </Popover.Trigger>
        <Popover.Content width="280px" padding={3}>
          <ColumnFilterForm
            column={filter.column}
            filter={filter}
            offered={offered}
            disabled={disabled}
            isLimitReached={false}
            onApply={onApply}
            onRemove={onRemove}
            inputRef={inputRef}
            onDone={() => setOpen(false)}
          />
        </Popover.Content>
      </Popover.Root>
      <IconButton
        size="2xs"
        variant="ghost"
        aria-label={`Remove filter ${label}`}
        flexShrink={0}
        disabled={disabled}
        onClick={onRemove}
      >
        <X size={12} />
      </IconButton>
    </Box>
  );
}
