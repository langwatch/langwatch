/**
 * One input that edits parameters and offers what the run declares.
 * @see specs/features/agent-testing/parameter-autocomplete.feature
 */

import {
  Badge,
  Box,
  chakra,
  HStack,
  Input,
  Text,
  Textarea,
} from "@langwatch/design-system/primitives";
import { SuggestionPanel } from "@langwatch/design-system/suggestion-panel";
import { type ChangeEvent, useId, useRef } from "react";

import type { DeclaredParameter } from "../../../../behavior/suites/use-run-suite.ts";
import {
  DIALOG_FIELD_STYLE,
  FieldError,
} from "../../../elements/agent-testing/shared/dialog-fields.tsx";
import type { ParameterFieldMode, ParameterSuggestionRow } from "./parameter-suggestions.ts";
import { useParameterLineField } from "./use-parameter-line-field.ts";

const LINE_MODE: ParameterFieldMode = { kind: "line" };

export function ParameterLineField({
  value,
  onChange,
  definitions,
  mode = LINE_MODE,
  placeholder,
  disabled = false,
  error,
  ariaLabel,
  testId,
  flex,
  minWidth,
  grows = false,
}: {
  value: string;
  onChange: (value: string) => void;
  /** The parameters the run declares, which the list offers. */
  definitions: readonly DeclaredParameter[];
  /** What the field edits: the whole line, or one row's name or value. */
  mode?: ParameterFieldMode;
  placeholder?: string;
  disabled?: boolean;
  /** What the server refused about this field, read under it. */
  error?: string;
  ariaLabel: string;
  testId: string;
  flex?: string | number;
  minWidth?: number | string;
  /** Wraps and grows to fit its text, for a value that may be a whole JSON object or list. */
  grows?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const list = useParameterLineField({
    value,
    onChange,
    definitions,
    mode,
    inputRef,
  });
  const listboxId = useId();
  const optionId = (index: number) => `${listboxId}-option-${index}`;
  const activeIndex = list.ui.selectedIndex;
  const fieldProps = {
    ref: (element: HTMLInputElement | HTMLTextAreaElement | null) => {
      inputRef.current = element;
    },
    autoComplete: "off",
    spellCheck: false,
    "aria-label": ariaLabel,
    "aria-invalid": error ? true : undefined,
    "aria-expanded": list.isListOpen,
    "aria-autocomplete": "list" as const,
    role: "combobox",
    "aria-controls": list.isListOpen ? listboxId : undefined,
    "aria-activedescendant":
      list.isListOpen && list.items[activeIndex] ? optionId(activeIndex) : undefined,
    placeholder,
    value,
    disabled,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      list.edit({
        text: event.target.value,
        at: event.target.selectionStart ?? event.target.value.length,
      }),
    onKeyDown: list.onKeyDown,
    onKeyUp: list.syncCursor,
    onClick: list.syncCursor,
    onFocus: () => {
      list.syncCursor();
      list.open();
    },
    onBlur: list.closeAfterBlur,
    "data-testid": testId,
  };

  return (
    <Box position="relative" flex={flex} minWidth={minWidth}>
      {grows ? (
        <Textarea
          {...DIALOG_FIELD_STYLE}
          autoresize
          rows={1}
          resize="none"
          maxHeight="240px"
          width="full"
          fontFamily="mono"
          textStyle="caption"
          {...fieldProps}
        />
      ) : (
        // A native input carries the ARIA 1.2 combobox role; Input lends it the field's look.
        <Input {...DIALOG_FIELD_STYLE} asChild width="full" fontFamily="mono" textStyle="caption">
          <input {...fieldProps} />
        </Input>
      )}
      {list.isListOpen && (
        <SuggestionPanel testId={`${testId}-suggestions`} listboxId={listboxId}>
          {list.items.map((row, index) => (
            <ParameterSuggestionRowView
              key={`${row.kind}:${row.value}`}
              id={optionId(index)}
              row={row}
              isSelected={index === activeIndex}
              onSelect={list.accept}
            />
          ))}
        </SuggestionPanel>
      )}
      <FieldError message={error} />
    </Box>
  );
}

/** Where a key comes from, in one word or the agent's label. */
function SourceBadge({ row }: { row: ParameterSuggestionRow }) {
  if (!row.source) return null;
  return (
    <Badge
      size="xs"
      variant="subtle"
      colorPalette={row.source === "agent" ? "purple" : "blue"}
      flexShrink={0}
      marginLeft="auto"
      maxWidth="160px"
      truncate
    >
      {row.source === "agent" ? (row.agentLabel ?? "agent") : "scenario"}
    </Badge>
  );
}

/** One row of the list: a key with what it is, or a value. */
function ParameterSuggestionRowView({
  id,
  row,
  isSelected,
  onSelect,
}: {
  /** What the input names in `aria-activedescendant` while this row leads. */
  id: string;
  row: ParameterSuggestionRow;
  isSelected: boolean;
  onSelect: (row: ParameterSuggestionRow) => void;
}) {
  return (
    <chakra.button
      id={id}
      type="button"
      display="flex"
      alignItems="center"
      width="full"
      paddingX={3}
      paddingY={1.5}
      gap={2}
      textAlign="left"
      bg={isSelected ? "blue.solid/12" : "transparent"}
      color="fg"
      cursor="pointer"
      _hover={{ bg: "blue.solid/8" }}
      onMouseDown={(event) => {
        // mouseDown, so the input's blur does not close the list first.
        event.preventDefault();
        onSelect(row);
      }}
      // The design system has no listbox option, and a native <option> holds text only.
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- rich row in an ARIA listbox
      role="option"
      aria-selected={isSelected}
      data-testid={`parameter-suggestion-${row.kind}-${row.value}`}
    >
      <HStack gap={2} minWidth={0} flex={1}>
        <Text textStyle="xs" fontFamily="mono" fontWeight="medium" flexShrink={0}>
          {row.label}
        </Text>
        {row.description && (
          <Text textStyle="2xs" color="fg.subtle" truncate minWidth={0}>
            {row.description}
          </Text>
        )}
        {row.defaultText !== undefined && row.defaultText !== "" && (
          <Text textStyle="2xs" color="fg.subtle" fontFamily="mono" flexShrink={0}>
            default {row.defaultText}
          </Text>
        )}
        {row.isTyped && (
          <Text textStyle="2xs" color="fg.subtle" flexShrink={0}>
            as typed
          </Text>
        )}
        <SourceBadge row={row} />
      </HStack>
    </chakra.button>
  );
}
