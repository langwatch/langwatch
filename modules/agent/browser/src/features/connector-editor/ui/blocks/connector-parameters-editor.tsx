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
  VStack,
} from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { ChevronDown, ChevronRight, Plus, X } from "lucide-react";
import { useState } from "react";

import type { RunParameterRow } from "../../../../model/run-parameter-rows.ts";
import { HttpBodyCodeEditor } from "../../../../ui/elements/http-body-code-editor.tsx";
import type { ConnectorForm, ConnectorFormErrors } from "../../model/connector-form.ts";
import {
  BLANK_CONNECTOR_PARAMETER_ROW,
  CONNECTOR_PARAMETER_KINDS,
  connectorParameterErrorsOf,
  connectorParameterRowsOf,
  formWithConnectorParameters,
  kindOf,
  nameOf,
  rowWithKind,
  scalarOptionsOf,
  type ConnectorParameterKind,
  type ConnectorParameterRow,
} from "../../model/connector-parameter-rows.ts";
import type { FixtureTypeRow } from "../../model/fixture-type-rows.ts";

type ParameterLists = Pick<ConnectorForm, "runParameters" | "fixtureTypes">;

/**
 * Every value a scenario passes to the connector, one row each: a text, number or true-or-false
 * value, or an object or list of objects described by a JSON Schema. Opens while it holds any.
 */
export function ConnectorParametersEditor({
  form,
  errors,
  onChange,
}: {
  form: ParameterLists;
  errors: ConnectorFormErrors;
  onChange: (values: ParameterLists) => void;
}) {
  // Until the user toggles it, the section follows the rows, which may load after mounting.
  const [openChoice, setOpenChoice] = useState<boolean | undefined>(void 0);
  const rows = connectorParameterRowsOf(form);
  const problems = connectorParameterErrorsOf({ rows, errors });
  const hasErrors = problems.list.length > 0 || problems.rows.some(Boolean);
  const isOpen = hasErrors || (openChoice ?? rows.length > 0);
  const atLimit = form.runParameters.rows.length >= MAX_AGENT_RUN_PARAMETERS;

  // An edit pins the section open, so removing the last row keeps the empty state and Add visible.
  const change = (next: readonly ConnectorParameterRow[]) => {
    setOpenChoice(true);
    onChange(formWithConnectorParameters({ form, rows: next }));
  };
  const update = (index: number, row: ConnectorParameterRow) =>
    change(rows.map((current, at) => (at === index ? row : current)));

  return (
    <Collapsible.Root
      open={isOpen}
      onOpenChange={({ open }) => setOpenChoice(open)}
      data-testid="connector-parameters-section"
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
          Parameters
        </Text>
        {rows.length > 0 && <Badge size="sm">{rows.length}</Badge>}
      </Collapsible.Trigger>
      <Collapsible.Content>
        <VStack align="stretch" gap={3} paddingTop={3}>
          <Text fontSize="sm" color="fg.muted">
            Values a scenario passes to this connector by name. A default fills in what a scenario
            leaves out.
          </Text>
          {rows.length === 0 && (
            <Text fontSize="sm" color="fg.subtle" data-testid="connector-parameters-empty">
              No parameters yet.
            </Text>
          )}
          {rows.map((row, index) => (
            // Rows are addressed by position: a name is empty while it is typed.
            <ParameterRowFields
              key={index}
              index={index}
              row={row}
              error={problems.rows[index]}
              onUpdate={(next) => update(index, next)}
              onRemove={() => change(rows.filter((_, at) => at !== index))}
            />
          ))}
          {problems.list.map((message) => (
            <Text
              key={message}
              fontSize="xs"
              color="fg.error"
              role="alert"
              data-testid="connector-parameters-error"
            >
              {message}
            </Text>
          ))}
          <HStack gap={3}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={atLimit}
              onClick={() => change([...rows, BLANK_CONNECTOR_PARAMETER_ROW])}
              data-testid="add-connector-parameter-button"
            >
              <Plus size={14} />
              Add parameter
            </Button>
            {atLimit && (
              <Text fontSize="xs" color="fg.muted">
                A connector declares at most {MAX_AGENT_RUN_PARAMETERS} text, number or true or
                false parameters.
              </Text>
            )}
          </HStack>
        </VStack>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

function ParameterRowFields({
  index,
  row,
  error,
  onUpdate,
  onRemove,
}: {
  index: number;
  row: ConnectorParameterRow;
  error: string | undefined;
  onUpdate: (row: ConnectorParameterRow) => void;
  onRemove: () => void;
}) {
  const label = `Parameter ${index + 1}`;
  const name = nameOf(row);
  const rename = (next: string): ConnectorParameterRow =>
    "entity" in row
      ? { entity: { ...row.entity, name: next } }
      : { scalar: { ...row.scalar, name: next } };

  return (
    <VStack
      align="stretch"
      gap={2}
      padding={3}
      borderWidth="1px"
      borderRadius="md"
      data-testid={`connector-parameter-${index}`}
    >
      <HStack gap={2}>
        <Input
          value={name}
          onChange={(event) => onUpdate(rename(event.target.value))}
          placeholder="tier"
          size="sm"
          fontFamily="mono"
          flex={1}
          aria-label={`${label} name`}
          data-testid={`connector-parameter-name-${index}`}
        />
        <NativeSelect.Root size="sm" width="160px">
          <NativeSelect.Field
            value={kindOf(row)}
            onChange={(event) =>
              onUpdate(rowWithKind({ row, kind: event.target.value as ConnectorParameterKind }))
            }
            aria-label={`${label} kind`}
            data-testid={`connector-parameter-kind-${index}`}
          >
            {CONNECTOR_PARAMETER_KINDS.map((kind) => (
              <option key={kind.value} value={kind.value}>
                {kind.label}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
        <Tooltip content="Remove parameter" positioning={{ placement: "top" }}>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            colorPalette="gray"
            color="fg.subtle"
            onClick={onRemove}
            aria-label={`Remove ${label.toLowerCase()}`}
            data-testid={`remove-connector-parameter-${index}`}
          >
            <X size={14} />
          </Button>
        </Tooltip>
      </HStack>
      {"entity" in row ? (
        <EntityFields
          index={index}
          label={label}
          row={row.entity}
          onUpdate={(entity) => onUpdate({ entity })}
        />
      ) : (
        <ScalarFields
          index={index}
          label={label}
          row={row.scalar}
          onUpdate={(scalar) => onUpdate({ scalar })}
        />
      )}
      {error && (
        <Text
          fontSize="xs"
          color="fg.error"
          role="alert"
          data-testid={`connector-parameter-error-${index}`}
        >
          {error}
        </Text>
      )}
    </VStack>
  );
}

function ScalarFields({
  index,
  label,
  row,
  onUpdate,
}: {
  index: number;
  label: string;
  row: RunParameterRow;
  onUpdate: (row: RunParameterRow) => void;
}) {
  const isBoolean = row.type === "boolean";
  return (
    <>
      <Grid templateColumns={isBoolean ? "1fr" : "1fr 1fr"} gap={2} alignItems="center">
        {!isBoolean && (
          <Input
            value={row.options}
            onChange={(event) => onUpdate({ ...row, options: event.target.value })}
            placeholder="Options, comma-separated (any value when empty)"
            size="sm"
            fontFamily="mono"
            aria-label={`${label} options, comma-separated`}
            data-testid={`connector-parameter-options-${index}`}
          />
        )}
        <DefaultControl index={index} label={label} row={row} onUpdate={onUpdate} />
      </Grid>
      <HStack gap={3}>
        <Input
          value={row.description}
          onChange={(event) => onUpdate({ ...row, description: event.target.value })}
          placeholder="What the value changes"
          size="sm"
          flex={1}
          aria-label={`${label} description`}
          data-testid={`connector-parameter-description-${index}`}
        />
        <Checkbox
          checked={row.required}
          onCheckedChange={({ checked }) => onUpdate({ ...row, required: checked === true })}
          inputProps={{ "aria-label": `${label} required` }}
        >
          Required
        </Checkbox>
      </HStack>
    </>
  );
}

/** The default as the kind takes it: one of the options, a number, on or off, or text. */
function DefaultControl({
  index,
  label,
  row,
  onUpdate,
}: {
  index: number;
  label: string;
  row: RunParameterRow;
  onUpdate: (row: RunParameterRow) => void;
}) {
  const testId = `connector-parameter-default-${index}`;
  const setDefault = (defaultValue: string) => onUpdate({ ...row, defaultValue });
  if (row.type === "boolean") {
    return (
      <Checkbox
        checked={row.defaultValue === "true"}
        onCheckedChange={({ checked }) => setDefault(checked === true ? "true" : "false")}
        inputProps={{ "aria-label": `${label} default` }}
      >
        On by default
      </Checkbox>
    );
  }
  const options = scalarOptionsOf(row);
  if (options.length > 0) {
    return (
      <NativeSelect.Root size="sm">
        <NativeSelect.Field
          value={row.defaultValue}
          onChange={(event) => setDefault(event.target.value)}
          aria-label={`${label} default`}
          data-testid={testId}
        >
          <option value="">No default</option>
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
    );
  }
  return (
    <Input
      value={row.defaultValue}
      onChange={(event) => setDefault(event.target.value)}
      type={row.type === "number" ? "number" : "text"}
      placeholder="No default"
      size="sm"
      fontFamily="mono"
      aria-label={`${label} default`}
      data-testid={testId}
    />
  );
}

function EntityFields({
  index,
  label,
  row,
  onUpdate,
}: {
  index: number;
  label: string;
  row: FixtureTypeRow;
  onUpdate: (row: FixtureTypeRow) => void;
}) {
  return (
    <>
      <Input
        value={row.description}
        onChange={(event) => onUpdate({ ...row, description: event.target.value })}
        placeholder={row.list ? "What one of these is" : "What this object is"}
        size="sm"
        aria-label={`${label} description`}
        data-testid={`connector-parameter-description-${index}`}
      />
      <Text fontSize="xs" color="fg.muted">
        Fields, as a JSON Schema. Their defaults fill in what a scenario leaves out.
      </Text>
      <Box data-testid={`connector-parameter-schema-${index}`}>
        <HttpBodyCodeEditor
          value={row.schemaText}
          onChange={(schemaText) => onUpdate({ ...row, schemaText })}
          language="json"
        />
      </Box>
    </>
  );
}
