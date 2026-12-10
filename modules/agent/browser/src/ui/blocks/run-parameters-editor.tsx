import { MAX_AGENT_RUN_PARAMETERS } from "@langwatch/agent-contract";
import { Checkbox } from "@langwatch/design-system/checkbox";
import {
  Badge,
  Box,
  Button,
  Collapsible,
  Grid,
  HStack,
  Input,
  NativeSelect,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { AlertCircle, ChevronDown, ChevronRight, Plus, X } from "lucide-react";
import { useCallback, useRef, useState, type ReactNode } from "react";

import {
  BLANK_RUN_PARAMETER_ROW,
  jsonDefaultError,
  jsonDefaultKind,
  RUN_PARAMETER_TYPES,
  rowWithDefault,
  rowWithType,
  type RunParameterErrors,
  type RunParameterRow,
  type RunParameterType,
} from "../../model/run-parameter-rows.ts";

export type RunParametersEditorProps = {
  rows: readonly RunParameterRow[];
  onChange: (rows: RunParameterRow[]) => void;
  errors?: RunParameterErrors | undefined;
  disabled?: boolean;
};

/**
 * Name, type, options, default, required, remove. The header and each parameter lay these out in
 * grids of their own; the tracks have fixed minimums, so the grids line up. The description takes
 * its own line under the row, so the narrow cells keep a width their placeholders read at.
 */
const COLUMNS = "minmax(120px, 1.4fr) 104px minmax(96px, 1fr) minmax(96px, 1fr) 64px 28px";
/** The remove column and its gap, kept clear by the lines under a row so they end with Required. */
const REMOVE_GUTTER = "36px";

/** The run parameters an agent declares, in a section that opens while it holds any. */
export function RunParametersEditor({
  rows,
  onChange,
  errors,
  disabled = false,
}: RunParametersEditorProps) {
  // Until the user toggles it, the section follows the list, which may load after mounting.
  const [openChoice, setOpenChoice] = useState<boolean | undefined>(void 0);
  const hasErrors = Boolean(errors?.list) || Boolean(errors?.rows.some(Boolean));
  const isOpen = hasErrors || (openChoice ?? rows.length > 0);
  const atLimit = rows.length >= MAX_AGENT_RUN_PARAMETERS;

  // An edit pins the section open, so removing the last row keeps the empty state and Add visible.
  const change = (next: RunParameterRow[]) => {
    setOpenChoice(true);
    onChange(next);
  };
  const update = (index: number, row: RunParameterRow) =>
    change(rows.map((current, at) => (at === index ? row : current)));

  return (
    <Collapsible.Root
      open={isOpen}
      onOpenChange={({ open }) => setOpenChoice(open)}
      data-testid="run-parameters-section"
    >
      <Collapsible.Trigger
        display="flex"
        alignItems="center"
        gap={2}
        width="full"
        cursor="pointer"
        textAlign="start"
      >
        {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <Text as="span" fontSize="sm" fontWeight="medium">
          Run parameters
        </Text>
        {rows.length > 0 && <Badge size="sm">{rows.length}</Badge>}
      </Collapsible.Trigger>
      <Collapsible.Content>
        <VStack align="stretch" gap={3} paddingTop={3}>
          <Text fontSize="sm" color="fg.muted">
            Values a run passes to this agent by name. A scenario declaring the same name sets the
            default. A default may be a JSON object or list.
          </Text>
          {rows.length === 0 ? (
            <Text fontSize="sm" color="fg.subtle" data-testid="run-parameters-empty">
              No run parameters yet.
            </Text>
          ) : (
            <VStack align="stretch" gap={4}>
              <Grid templateColumns={COLUMNS} gap={2} marginBottom={-2}>
                <ColumnLabel>Name</ColumnLabel>
                <ColumnLabel>Type</ColumnLabel>
                <ColumnLabel>Options</ColumnLabel>
                <ColumnLabel>Default</ColumnLabel>
                <ColumnLabel>Required</ColumnLabel>
                <span />
              </Grid>
              {rows.map((row, index) => (
                // Rows are addressed by position: a name is empty while it is typed.
                <ParameterRow
                  key={index}
                  index={index}
                  row={row}
                  error={errors?.rows[index]}
                  disabled={disabled}
                  onUpdate={(next) => update(index, next)}
                  onRemove={() => change(rows.filter((_, at) => at !== index))}
                />
              ))}
            </VStack>
          )}
          {errors?.list && (
            <Text fontSize="xs" color="fg.error" role="alert" data-testid="run-parameters-error">
              {errors.list}
            </Text>
          )}
          {!disabled && (
            <HStack gap={3}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={atLimit}
                onClick={() => change([...rows, BLANK_RUN_PARAMETER_ROW])}
                data-testid="add-run-parameter-button"
              >
                <Plus size={14} />
                Add parameter
              </Button>
              {atLimit && (
                <Text fontSize="xs" color="fg.muted">
                  An agent declares at most {MAX_AGENT_RUN_PARAMETERS} run parameters.
                </Text>
              )}
            </HStack>
          )}
        </VStack>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

type DefaultControl = HTMLInputElement | HTMLTextAreaElement;

/**
 * Typing that opens or empties a JSON default swaps its field for another element, so the new
 * one takes the focus and the caret, and the typing carries on.
 */
function useFocusAcrossSwap() {
  const swapping = useRef(false);
  const markSwap = () => {
    swapping.current = true;
  };
  const controlRef = useCallback((control: DefaultControl | null) => {
    if (!control || !swapping.current) return;
    swapping.current = false;
    control.focus();
    control.setSelectionRange(control.value.length, control.value.length);
  }, []);
  return { markSwap, controlRef };
}

/** One parameter: its cells, then a JSON default on its own line, then its save problem. */
function ParameterRow({
  index,
  row,
  error,
  disabled,
  onUpdate,
  onRemove,
}: {
  index: number;
  row: RunParameterRow;
  error: string | undefined;
  disabled: boolean;
  onUpdate: (row: RunParameterRow) => void;
  onRemove: () => void;
}) {
  const { markSwap, controlRef } = useFocusAcrossSwap();
  const jsonError = jsonDefaultError(row);
  const updateDefault = (text: string) => {
    const next = rowWithDefault({ row, text });
    if (next.defaultAsJson !== row.defaultAsJson) markSwap();
    onUpdate(next);
  };
  const isJson = row.defaultAsJson === true && row.type !== "boolean";
  const errorId = `run-parameter-json-error-${index}`;

  return (
    // A fieldset groups the row; its browser border, margin, padding and min width are reset.
    <VStack
      as="fieldset"
      align="stretch"
      gap={2}
      border="none"
      margin={0}
      padding={0}
      minWidth={0}
      aria-label={`Parameter ${index + 1}`}
      data-testid={`run-parameter-row-${index}`}
    >
      <Grid templateColumns={COLUMNS} gap={2} alignItems="center">
        <RowCells
          index={index}
          row={row}
          disabled={disabled}
          defaultField={
            isJson ? (
              // The box sits right under the row; the tag only says where the default went.
              <Badge size="sm" variant="subtle" justifySelf="start" fontFamily="mono">
                JSON
              </Badge>
            ) : (
              <DefaultField
                index={index}
                row={row}
                disabled={disabled}
                controlRef={controlRef}
                onText={updateDefault}
              />
            )
          }
          onUpdate={onUpdate}
          onRemove={onRemove}
        />
      </Grid>
      {isJson && (
        <VStack align="stretch" gap={1} paddingRight={REMOVE_GUTTER}>
          <Textarea
            ref={controlRef}
            value={row.defaultValue}
            onChange={(event) => updateDefault(event.target.value)}
            size="sm"
            autoresize
            resize="none"
            rows={1}
            maxHeight="240px"
            fontFamily="mono"
            spellCheck={false}
            disabled={disabled}
            aria-label={`Parameter ${index + 1} default, as JSON`}
            aria-invalid={jsonError !== void 0 || undefined}
            aria-describedby={jsonError ? errorId : undefined}
            data-testid={`run-parameter-default-${index}`}
          />
          {jsonError && (
            <HStack gap={1} color="fg.error" data-testid={errorId}>
              <AlertCircle size={12} aria-hidden />
              <Text id={errorId} fontSize="xs">
                {jsonError}
              </Text>
            </HStack>
          )}
        </VStack>
      )}
      <Box paddingRight={REMOVE_GUTTER}>
        <Input
          value={row.description}
          onChange={(event) => onUpdate({ ...row, description: event.target.value })}
          placeholder="Description: what the value changes"
          size="sm"
          disabled={disabled}
          aria-label={`Parameter ${index + 1} description`}
          data-testid={`run-parameter-description-${index}`}
        />
      </Box>
      {error && error !== jsonError && (
        <Text
          fontSize="xs"
          color="fg.error"
          role="alert"
          data-testid={`run-parameter-error-${index}`}
        >
          {error}
        </Text>
      )}
    </VStack>
  );
}

function RowCells({
  index,
  row,
  disabled,
  defaultField,
  onUpdate,
  onRemove,
}: {
  index: number;
  row: RunParameterRow;
  disabled: boolean;
  defaultField: ReactNode;
  onUpdate: (row: RunParameterRow) => void;
  onRemove: () => void;
}) {
  const label = `Parameter ${index + 1}`;
  const isBoolean = row.type === "boolean";
  const isJson = row.defaultAsJson === true;

  return (
    <>
      <Input
        value={row.name}
        onChange={(event) => onUpdate({ ...row, name: event.target.value })}
        placeholder="world"
        size="sm"
        fontFamily="mono"
        disabled={disabled}
        aria-label={`${label} name`}
        data-testid={`run-parameter-name-${index}`}
      />
      <TypeField index={index} row={row} disabled={disabled} onUpdate={onUpdate} />
      <Input
        value={isJson ? "" : row.options}
        onChange={(event) => onUpdate({ ...row, options: event.target.value })}
        placeholder={optionsPlaceholder(row)}
        size="sm"
        fontFamily="mono"
        disabled={disabled || isBoolean || isJson}
        aria-label={`${label} options, comma-separated`}
        data-testid={`run-parameter-options-${index}`}
      />
      {defaultField}
      <Box display="flex" justifyContent="center">
        <Checkbox
          checked={row.required}
          disabled={disabled}
          onCheckedChange={({ checked }) => onUpdate({ ...row, required: checked === true })}
          inputProps={{ "aria-label": `${label} required` }}
        />
      </Box>
      {disabled ? (
        <span />
      ) : (
        <Tooltip content="Remove parameter" positioning={{ placement: "top" }}>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            colorPalette="gray"
            color="fg.subtle"
            onClick={onRemove}
            aria-label={`Remove ${label.toLowerCase()}`}
            data-testid={`remove-run-parameter-${index}`}
          >
            <X size={14} />
          </Button>
        </Tooltip>
      )}
    </>
  );
}

/** A JSON default takes any value, so it lists no options. */
function optionsPlaceholder(row: RunParameterRow): string {
  if (row.defaultAsJson) return "None";
  return row.type === "boolean" ? "true, false" : "Any value";
}

/** The declared type, or, while the default is JSON, the kind that JSON is, which is saved. */
function TypeField({
  index,
  row,
  disabled,
  onUpdate,
}: {
  index: number;
  row: RunParameterRow;
  disabled: boolean;
  onUpdate: (row: RunParameterRow) => void;
}) {
  const label = `Parameter ${index + 1} type`;
  if (row.defaultAsJson) {
    return (
      <Tooltip
        content="Set by the JSON default. Clear the default to pick a type."
        positioning={{ placement: "top" }}
      >
        <Text
          fontSize="sm"
          fontFamily="mono"
          paddingX={3}
          aria-label={label}
          data-testid={`run-parameter-type-${index}`}
        >
          {jsonDefaultKind(row)}
        </Text>
      </Tooltip>
    );
  }
  return (
    <NativeSelect.Root size="sm" disabled={disabled}>
      <NativeSelect.Field
        value={row.type}
        onChange={(event) =>
          onUpdate(rowWithType({ row, type: event.target.value as RunParameterType }))
        }
        aria-label={label}
        data-testid={`run-parameter-type-${index}`}
      >
        {RUN_PARAMETER_TYPES.map((type) => (
          <option key={type} value={type}>
            {type}
          </option>
        ))}
      </NativeSelect.Field>
      <NativeSelect.Indicator />
    </NativeSelect.Root>
  );
}

/** A boolean picks true or false; anything else is typed as one value, or opens as JSON. */
function DefaultField({
  index,
  row,
  disabled,
  controlRef,
  onText,
}: {
  index: number;
  row: RunParameterRow;
  disabled: boolean;
  controlRef: (control: DefaultControl | null) => void;
  onText: (text: string) => void;
}) {
  const label = `Parameter ${index + 1} default`;
  const testId = `run-parameter-default-${index}`;

  if (row.type === "boolean") {
    return (
      <NativeSelect.Root size="sm" disabled={disabled}>
        <NativeSelect.Field
          value={row.defaultValue}
          onChange={(event) => onText(event.target.value)}
          aria-label={label}
          data-testid={testId}
        >
          <option value="">none</option>
          <option value="true">true</option>
          <option value="false">false</option>
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
    );
  }
  return (
    <Input
      ref={controlRef}
      value={row.defaultValue}
      onChange={(event) => onText(event.target.value)}
      placeholder="None"
      size="sm"
      fontFamily="mono"
      disabled={disabled}
      aria-label={label}
      data-testid={testId}
    />
  );
}

function ColumnLabel({ children }: { children: ReactNode }) {
  return (
    <Text textStyle="micro" color="fg.subtle">
      {children}
    </Text>
  );
}
