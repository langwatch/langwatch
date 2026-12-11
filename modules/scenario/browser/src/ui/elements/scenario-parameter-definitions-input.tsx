import {
  displayOptionalValue,
  INVALID_JSON_DEFAULT_MESSAGE,
  parseJsonObjectValue,
  serializeOptionalScalarValue,
} from "@langwatch/design-system/json-value-text";
import {
  Badge,
  Box,
  Button,
  HStack,
  Input,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import { Switch } from "@langwatch/design-system/switch";
import { Tooltip } from "@langwatch/design-system/tooltip";
import type { ScenarioParameterDefinition } from "@langwatch/scenario-contract";
import { AlertCircle, Braces, Plus, X } from "lucide-react";
import { useCallback, useRef, useState, type ReactNode } from "react";

import {
  isUnparsedJsonDefault,
  UnparsedJsonDefault,
} from "../../model/scenarios/unparsed-json-default.ts";

type ScenarioParameterDefinitionsInputProps = {
  value: ScenarioParameterDefinition[];
  onChange: (value: ScenarioParameterDefinition[]) => void;
  /** Validation message for the row at the same index. */
  rowErrors?: (string | undefined)[];
  disabled?: boolean;
};

/** Scenario parameter rows. An empty definition list renders one draft row. */
export function ScenarioParameterDefinitionsInput({
  value,
  onChange,
  rowErrors,
  disabled = false,
}: ScenarioParameterDefinitionsInputProps) {
  const rows = value.length > 0 ? value : [BLANK_DEFINITION];

  const handleAdd = () => {
    onChange([...rows, { name: "" }]);
  };

  const handleRemove = (index: number) => {
    onChange(value.filter((_, i) => i !== index));
  };

  const handleUpdate: UpdateRow = ({ index, patch }) => {
    const definition = rows[index];
    if (!definition) {
      return;
    }
    const updated = [...rows];
    updated[index] = withoutEmptyFields({ ...definition, ...patch });
    onChange(updated);
  };

  return (
    <VStack align="stretch" gap={2} data-testid="scenario-parameters-list">
      <HStack gap={2} paddingRight={8}>
        <ColumnLabel flex={NAME_FLEX}>Name</ColumnLabel>
        <ColumnLabel flex={DESCRIPTION_FLEX}>Description</ColumnLabel>
        <ColumnLabel flex={DEFAULT_VALUE_FLEX}>Default value</ColumnLabel>
        <ColumnLabel width={SECRET_WIDTH}>Secret</ColumnLabel>
      </HStack>

      {rows.map((definition, index) => (
        <ParameterRow
          // Rows are addressed by position: a name is empty while it is being
          // typed, so it cannot key the row.
          key={index}
          index={index}
          definition={definition}
          error={rowErrors?.[index]}
          disabled={disabled}
          onUpdate={handleUpdate}
          onRemove={handleRemove}
        />
      ))}

      {!disabled && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleAdd}
          alignSelf="start"
          data-testid="add-scenario-parameter-button"
        >
          <Plus size={14} />
          Add parameter
        </Button>
      )}
    </VStack>
  );
}

/** The row the editor shows when a scenario declares nothing yet. */
const BLANK_DEFINITION: ScenarioParameterDefinition = { name: "" };

/** Name and description flex; the switch keeps its fixed control width. */
const NAME_FLEX = 1.35;
const DESCRIPTION_FLEX = 1.65;
const DEFAULT_VALUE_FLEX = 1;
const SECRET_WIDTH = "52px";

/** Why a secret parameter's default value input is not writable. */
const SECRET_DEFAULT_TOOLTIP =
  "A secret parameter has no default value. Supply the value when the run starts.";

/** What the secret switch does, on the switch itself. */
const SECRET_SWITCH_TOOLTIP =
  "The value is a credential. The run delivers it to the target as secrets.NAME, and records the name without the value.";

/** Remove absent own keys so clearing a value clears the declaration field. */
function withoutEmptyFields(definition: ScenarioParameterDefinition): ScenarioParameterDefinition {
  const result: ScenarioParameterDefinition = { name: definition.name };

  if (definition.description !== void 0) {
    result.description = definition.description;
  }
  if (definition.defaultValue !== void 0) {
    result.defaultValue = definition.defaultValue;
  }
  if (definition.secret !== void 0) {
    result.secret = definition.secret;
  }

  return result;
}

function ParameterRow({
  index,
  definition,
  error,
  disabled,
  onUpdate,
  onRemove,
}: {
  index: number;
  definition: ScenarioParameterDefinition;
  error?: string;
  disabled: boolean;
  onUpdate: UpdateRow;
  onRemove: (index: number) => void;
}) {
  const isSecret = definition.secret === true;
  const jsonDefault = useJsonDefault({ index, definition, onUpdate });
  const showsJson = jsonDefault.edit !== void 0 && !isSecret;
  // The JSON field already says this under itself.
  const rowError = showsJson && error === INVALID_JSON_DEFAULT_MESSAGE ? void 0 : error;

  return (
    <VStack align="stretch" gap={1}>
      <HStack gap={2}>
        <Input
          value={definition.name}
          onChange={(e) => onUpdate({ index, patch: { name: e.target.value } })}
          placeholder="e.g. account_tier"
          size="sm"
          flex={NAME_FLEX}
          fontFamily="mono"
          textStyle="bodySm"
          disabled={disabled}
          aria-label={`Parameter ${index + 1} name`}
          data-testid={`scenario-parameter-name-${index}`}
        />
        <Input
          value={definition.description ?? ""}
          onChange={(e) =>
            onUpdate({
              index,
              patch: {
                description: e.target.value === "" ? void 0 : e.target.value,
              },
            })
          }
          placeholder="Which plan the customer is on"
          size="sm"
          flex={DESCRIPTION_FLEX}
          disabled={disabled}
          aria-label={`Parameter ${index + 1} description`}
          data-testid={`scenario-parameter-description-${index}`}
        />
        <DefaultValueCell
          index={index}
          definition={definition}
          disabled={disabled}
          isSecret={isSecret}
          showsJson={showsJson}
          jsonDefault={jsonDefault}
        />
        <SecretSwitchCell
          index={index}
          disabled={disabled}
          isSecret={isSecret}
          onUpdate={onUpdate}
        />
        {!disabled && (
          <Tooltip content="Remove parameter" positioning={{ placement: "top" }}>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              colorPalette="gray"
              onClick={() => onRemove(index)}
              color="fg.subtle"
              aria-label={`Remove parameter ${index + 1}`}
              data-testid={`remove-scenario-parameter-${index}`}
            >
              <X size={14} />
            </Button>
          </Tooltip>
        )}
      </HStack>
      {showsJson && jsonDefault.edit && (
        <JsonDefaultField
          index={index}
          edit={jsonDefault.edit}
          disabled={disabled}
          jsonDefault={jsonDefault}
        />
      )}
      {rowError && (
        <Text fontSize="xs" color="fg.error" data-testid={`scenario-parameter-error-${index}`}>
          {rowError}
        </Text>
      )}
    </VStack>
  );
}

type UpdateRow = (update: { index: number; patch: Partial<ScenarioParameterDefinition> }) => void;

/** A JSON default as typed, and the value it last handed to the form. */
type JsonEdit = { text: string; value: unknown };

type JsonDefault = {
  /** Present while the default is edited as JSON. */
  edit: JsonEdit | undefined;
  controlRef: (control: HTMLInputElement | HTMLTextAreaElement | null) => void;
  onScalarText: (text: string) => void;
  onJsonText: (text: string) => void;
  toggleJson: () => void;
};

function jsonEditOf(value: unknown): JsonEdit | undefined {
  if (isUnparsedJsonDefault(value)) return { text: value.text, value };
  if (typeof value !== "object" || value === null) return void 0;
  return { text: JSON.stringify(value, null, 2), value };
}

/** No default for empty text; text that does not parse is held so the save is refused. */
function jsonValueOf(text: string): ScenarioParameterDefinition["defaultValue"] {
  if (text.trim() === "") return void 0;
  return parseJsonObjectValue(text) ?? new UnparsedJsonDefault(text);
}

/**
 * The default as JSON text while it is an object or list, so typing is not reformatted on each
 * key. Only the JSON switch moves a default into or out of JSON, so text that starts with a
 * bracket, such as "[EN] Hello", stays a string. The field swapped in takes the focus.
 */
function useJsonDefault({
  index,
  definition,
  onUpdate,
}: {
  index: number;
  definition: ScenarioParameterDefinition;
  onUpdate: UpdateRow;
}): JsonDefault {
  const [edit, setEdit] = useState(() => jsonEditOf(definition.defaultValue));
  const swapping = useRef(false);

  // A value set from outside (a reset, a removed row above, the secret switch) replaces the text.
  const stored = JSON.stringify(definition.defaultValue);
  const shown = edit ? JSON.stringify(edit.value) : void 0;
  if ((edit && shown !== stored) || (!edit && jsonEditOf(definition.defaultValue))) {
    setEdit(jsonEditOf(definition.defaultValue));
  }

  const controlRef = useCallback((control: HTMLInputElement | HTMLTextAreaElement | null) => {
    if (!control || !swapping.current) return;
    swapping.current = false;
    control.focus();
    control.setSelectionRange(control.value.length, control.value.length);
  }, []);

  const onJsonText = (text: string) => {
    const value = jsonValueOf(text);
    setEdit({ text, value });
    onUpdate({ index, patch: { defaultValue: value } });
  };

  const onScalarText = (text: string) => {
    onUpdate({ index, patch: { defaultValue: serializeOptionalScalarValue(text) } });
  };

  // The text carries across as it reads, so switching off and on again gives the default back.
  const toggleJson = () => {
    swapping.current = true;
    if (edit) {
      setEdit(void 0);
      onScalarText(edit.text);
      return;
    }
    const value = definition.defaultValue;
    onJsonText(typeof value === "string" ? value : displayOptionalValue(value));
  };

  return { edit, controlRef, onScalarText, onJsonText, toggleJson };
}

function DefaultValueCell({
  index,
  definition,
  disabled,
  isSecret,
  showsJson,
  jsonDefault,
}: {
  index: number;
  definition: ScenarioParameterDefinition;
  disabled: boolean;
  isSecret: boolean;
  showsJson: boolean;
  jsonDefault: JsonDefault;
}) {
  return (
    <HStack flex={DEFAULT_VALUE_FLEX} minWidth={0} gap={1}>
      {showsJson ? (
        // The box sits right under the row; the tag only says where the default went.
        <Box flex={1} minWidth={0}>
          <Badge size="sm" variant="subtle" fontFamily="mono">
            JSON
          </Badge>
        </Box>
      ) : (
        <Tooltip
          content={SECRET_DEFAULT_TOOLTIP}
          disabled={!isSecret}
          positioning={{ placement: "top" }}
        >
          <Box flex={1} minWidth={0}>
            <Input
              ref={jsonDefault.controlRef}
              value={displayOptionalValue(definition.defaultValue)}
              onChange={(e) => jsonDefault.onScalarText(e.target.value)}
              placeholder={isSecret ? "" : "gold"}
              size="sm"
              width="full"
              fontFamily="mono"
              textStyle="bodySm"
              disabled={disabled || isSecret}
              aria-label={`Parameter ${index + 1} default value`}
              data-testid={`scenario-parameter-default-${index}`}
            />
          </Box>
        </Tooltip>
      )}
      <JsonSwitch
        index={index}
        isOn={showsJson}
        disabled={disabled || isSecret}
        onToggle={jsonDefault.toggleJson}
      />
    </HStack>
  );
}

/** Moves the default into or out of JSON; the only way a default becomes an object or list. */
function JsonSwitch({
  index,
  isOn,
  disabled,
  onToggle,
}: {
  index: number;
  isOn: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const hint = isOn
    ? "Enter the default as one value"
    : "Enter the default as a JSON object or list";
  return (
    <Tooltip content={hint} positioning={{ placement: "top" }}>
      <Button
        type="button"
        size="xs"
        variant={isOn ? "subtle" : "ghost"}
        colorPalette="gray"
        color={isOn ? "fg" : "fg.subtle"}
        onClick={onToggle}
        disabled={disabled}
        aria-pressed={isOn}
        aria-label={`Parameter ${index + 1} default as JSON`}
        data-testid={`scenario-parameter-json-switch-${index}`}
      >
        <Braces size={14} />
      </Button>
    </Tooltip>
  );
}

/** An object or list default, on its own line under the row so its JSON reads whole. */
function JsonDefaultField({
  index,
  edit,
  disabled,
  jsonDefault,
}: {
  index: number;
  edit: JsonEdit;
  disabled: boolean;
  jsonDefault: JsonDefault;
}) {
  const invalid = isUnparsedJsonDefault(edit.value);
  const errorId = `scenario-parameter-json-error-${index}`;
  return (
    <VStack align="stretch" gap={1} paddingRight={8}>
      <Textarea
        ref={jsonDefault.controlRef}
        value={edit.text}
        placeholder={'{"order_id": "A-1042"}'}
        onChange={(e) => jsonDefault.onJsonText(e.target.value)}
        size="sm"
        autoresize
        resize="none"
        rows={2}
        maxHeight="240px"
        fontFamily="mono"
        textStyle="bodySm"
        spellCheck={false}
        disabled={disabled}
        aria-label={`Parameter ${index + 1} default value, as JSON`}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        data-testid={`scenario-parameter-default-${index}`}
      />
      {invalid && (
        <HStack gap={1} color="fg.error" data-testid={errorId}>
          <AlertCircle size={12} aria-hidden />
          <Text id={errorId} fontSize="xs">
            {INVALID_JSON_DEFAULT_MESSAGE}
          </Text>
        </HStack>
      )}
    </VStack>
  );
}

function SecretSwitchCell({
  index,
  disabled,
  isSecret,
  onUpdate,
}: {
  index: number;
  disabled: boolean;
  isSecret: boolean;
  onUpdate: UpdateRow;
}) {
  return (
    <Tooltip content={SECRET_SWITCH_TOOLTIP} positioning={{ placement: "top" }}>
      <Box width={SECRET_WIDTH} flexShrink={0}>
        <Switch
          size="sm"
          checked={isSecret}
          disabled={disabled}
          onCheckedChange={({ checked }) =>
            onUpdate({
              index,
              // A secret carries no default: the value is supplied when the
              // run starts, so whatever was typed is dropped here rather than
              // kept out of sight until the save is refused.
              patch: checked ? { secret: true, defaultValue: void 0 } : { secret: void 0 },
            })
          }
          inputProps={{
            "aria-label": `Parameter ${index + 1} secret`,
            "data-testid": `scenario-parameter-secret-${index}`,
          }}
        />
      </Box>
    </Tooltip>
  );
}

function ColumnLabel({
  children,
  flex,
  width,
}: {
  children: ReactNode;
  flex?: number;
  width?: string;
}) {
  return (
    <Text
      textStyle="micro"
      color="fg.subtle"
      flex={flex}
      width={width}
      flexShrink={width ? 0 : void 0}
    >
      {children}
    </Text>
  );
}
