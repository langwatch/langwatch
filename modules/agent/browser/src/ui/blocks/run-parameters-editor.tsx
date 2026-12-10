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
import { ChevronDown, ChevronRight, Plus, X } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";

import {
  BLANK_RUN_PARAMETER_ROW,
  hasJsonDefault,
  jsonDefaultIsInvalid,
  RUN_PARAMETER_TYPES,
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

const COLUMNS =
  "minmax(160px, 1.6fr) 104px minmax(0, 1.2fr) minmax(0, 1fr) 64px minmax(0, 1.6fr) 28px";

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
            default.
          </Text>
          {rows.length === 0 ? (
            <Text fontSize="sm" color="fg.subtle" data-testid="run-parameters-empty">
              No run parameters yet.
            </Text>
          ) : (
            <Grid templateColumns={COLUMNS} gap={2} alignItems="center">
              <ColumnLabel>Name</ColumnLabel>
              <ColumnLabel>Type</ColumnLabel>
              <ColumnLabel>Options</ColumnLabel>
              <ColumnLabel>Default</ColumnLabel>
              <ColumnLabel>Required</ColumnLabel>
              <ColumnLabel>Description</ColumnLabel>
              <span />
              {rows.map((row, index) => (
                // Rows are addressed by position: a name is empty while it is typed.
                <Fragment key={index}>
                  <RowCells
                    index={index}
                    row={row}
                    disabled={disabled}
                    onUpdate={(next) => update(index, next)}
                    onRemove={() => change(rows.filter((_, at) => at !== index))}
                  />
                  {errors?.rows[index] && (
                    <Text
                      gridColumn="1 / -1"
                      fontSize="xs"
                      color="fg.error"
                      role="alert"
                      data-testid={`run-parameter-error-${index}`}
                    >
                      {errors.rows[index]}
                    </Text>
                  )}
                </Fragment>
              ))}
            </Grid>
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

function RowCells({
  index,
  row,
  disabled,
  onUpdate,
  onRemove,
}: {
  index: number;
  row: RunParameterRow;
  disabled: boolean;
  onUpdate: (row: RunParameterRow) => void;
  onRemove: () => void;
}) {
  const label = `Parameter ${index + 1}`;
  const isBoolean = row.type === "boolean";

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
      <NativeSelect.Root size="sm" disabled={disabled}>
        <NativeSelect.Field
          value={row.type}
          onChange={(event) =>
            onUpdate(rowWithType({ row, type: event.target.value as RunParameterType }))
          }
          aria-label={`${label} type`}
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
      <Input
        value={row.options}
        onChange={(event) => onUpdate({ ...row, options: event.target.value })}
        placeholder={isBoolean ? "true, false" : "Any value"}
        size="sm"
        fontFamily="mono"
        disabled={disabled || isBoolean}
        aria-label={`${label} options, comma-separated`}
        data-testid={`run-parameter-options-${index}`}
      />
      <DefaultField index={index} row={row} disabled={disabled} onUpdate={onUpdate} />
      <Box display="flex" justifyContent="center">
        <Checkbox
          checked={row.required}
          disabled={disabled}
          onCheckedChange={({ checked }) => onUpdate({ ...row, required: checked === true })}
          inputProps={{ "aria-label": `${label} required` }}
        />
      </Box>
      <Input
        value={row.description}
        onChange={(event) => onUpdate({ ...row, description: event.target.value })}
        placeholder="What the value changes"
        size="sm"
        disabled={disabled}
        aria-label={`${label} description`}
        data-testid={`run-parameter-description-${index}`}
      />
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

/** A boolean picks true or false; an object or list default is JSON; anything else is one value. */
function DefaultField({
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
  const label = `Parameter ${index + 1} default`;
  const testId = `run-parameter-default-${index}`;
  const update = (defaultValue: string) => onUpdate({ ...row, defaultValue });

  if (row.type === "boolean") {
    return (
      <NativeSelect.Root size="sm" disabled={disabled}>
        <NativeSelect.Field
          value={row.defaultValue}
          onChange={(event) => update(event.target.value)}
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
  if (hasJsonDefault(row)) {
    return (
      <Textarea
        value={row.defaultValue}
        onChange={(event) => update(event.target.value)}
        placeholder="None"
        size="sm"
        autoresize
        resize="none"
        rows={1}
        maxHeight="200px"
        fontFamily="mono"
        spellCheck={false}
        disabled={disabled}
        aria-label={`${label}, as JSON`}
        aria-invalid={jsonDefaultIsInvalid(row) || undefined}
        data-testid={testId}
      />
    );
  }
  return (
    <Input
      value={row.defaultValue}
      onChange={(event) => update(event.target.value)}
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
