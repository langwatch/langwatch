/**
 * An input schema in the prompt editor's variable rows (FieldEditorRow), read only. Options and
 * what uses an input sit in the row's info tooltip, as prompt variables do.
 * @see specs/features/agents/connected-agents-ui.feature
 */

import { FieldEditorName, FieldEditorRow } from "@langwatch/design-system/field-editor";
import { Badge, Box, chakra, Text, VStack } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { FieldTypeSelect } from "@langwatch/design-system/variable-mapping";
import { Info } from "lucide-react";

import type { InputSchemaRow } from "../../model/input-schema-rows.ts";

/** The prompt editor's type vocabulary, so a parameter reads like a prompt variable. */
const FIELD_TYPE_BY_SCHEMA_TYPE: Record<string, string> = {
  string: "str",
  integer: "int",
  number: "float",
  boolean: "bool",
  object: "dict",
};

/** One read-only variable row per input, an entity's fields indented under it. */
export function InputSchemaFieldRows({
  rows,
  usedBy,
}: {
  rows: readonly InputSchemaRow[];
  usedBy?: Readonly<Record<string, readonly string[]>>;
}) {
  return (
    <VStack align="stretch" gap={1} containerType="inline-size" data-testid="input-schema-rows">
      {rows.map((row) => (
        <VStack key={row.name} align="stretch" gap={1}>
          <ParameterRow row={row} usedBy={usedBy?.[row.name]} />
          {row.fields.length > 0 && (
            <VStack
              align="stretch"
              gap={1}
              marginLeft={4}
              paddingLeft={3}
              borderLeftWidth="1px"
              borderColor="border.muted"
              data-testid={`input-schema-fields-${row.name}`}
            >
              {row.fields.map((field) => (
                <ParameterRow key={field.name} row={field} />
              ))}
            </VStack>
          )}
        </VStack>
      ))}
    </VStack>
  );
}

function ParameterRow({ row, usedBy }: { row: InputSchemaRow; usedBy?: readonly string[] }) {
  const info = infoText({ row, usedBy });
  return (
    <FieldEditorRow
      data-testid={`input-schema-row-${row.name}`}
      typeControl={
        <FieldTypeSelect value={fieldType(row.type)} options={[]} onChange={noop} readOnly />
      }
      nameControl={
        <>
          <FieldEditorName
            value={row.name}
            editing={false}
            draft={row.name}
            readOnly
            ariaLabel={`Parameter ${row.name}`}
            onStartEdit={noop}
            onDraftChange={noop}
            onCommit={noop}
            onCancel={noop}
            displayTestId={`input-schema-name-${row.name}`}
            inputTestId={`input-schema-name-input-${row.name}`}
          />
          {row.required && (
            <Badge size="xs" variant="subtle" flexShrink={0}>
              required
            </Badge>
          )}
        </>
      }
      info={
        info ? (
          // Beside the icon: above it, the first row's tooltip covers the section heading.
          <Tooltip content={info} positioning={{ placement: "right" }}>
            <chakra.button
              type="button"
              aria-label={info}
              color="fg.subtle"
              cursor="help"
              flexShrink={0}
              display="inline-flex"
            >
              <Info size={14} />
            </chakra.button>
          </Tooltip>
        ) : undefined
      }
      separator={
        <Text color="fg.subtle" fontFamily="mono" textStyle="bodySm">
          =
        </Text>
      }
      valueLabel="Default"
      value={
        <Box
          minHeight="32px"
          display="flex"
          alignItems="center"
          paddingX={2}
          borderBottomWidth="1px"
          borderColor="border"
          fontFamily="mono"
          textStyle="bodySm"
          color={row.defaultText === null ? "fg.subtle" : "fg"}
        >
          {row.defaultText ?? "no default"}
        </Box>
      }
    />
  );
}

function fieldType(schemaType: string): string {
  if (schemaType.startsWith("list")) return "list";
  return FIELD_TYPE_BY_SCHEMA_TYPE[schemaType] ?? schemaType;
}

function infoText({ row, usedBy }: { row: InputSchemaRow; usedBy?: readonly string[] }) {
  const parts = [
    ...(row.options.length > 0 ? [`One of ${row.options.join(", ")}.`] : []),
    ...(usedBy && usedBy.length > 0 ? [`Used by ${usedBy.join(", ")}.`] : []),
  ];
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function noop() {}
