import { MAX_CONNECTOR_FIXTURE_TYPES } from "@langwatch/agent-contract";
import {
  Badge,
  Box,
  Button,
  Collapsible,
  HStack,
  Input,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { ChevronDown, ChevronRight, Plus, X } from "lucide-react";
import { useState } from "react";

import { HttpBodyCodeEditor } from "../../../../ui/elements/http-body-code-editor.tsx";
import {
  BLANK_FIXTURE_TYPE_ROW,
  type FixtureTypeErrors,
  type FixtureTypeRow,
} from "../../model/fixture-type-rows.ts";

const HELP_TEXT =
  "Entity types this connector's setup can create (users, orders…). Each has a JSON Schema; its defaults are the factory. Mark a field required only when setup cannot generate it.";

const KIND_ITEMS = [
  { value: "single", label: "Single" },
  { value: "list", label: "List" },
];

/** The entity types a connector's setup can create, in a section that opens while it holds any. */
export function ConnectorFixtureTypesEditor({
  rows,
  onChange,
  errors,
}: {
  rows: readonly FixtureTypeRow[];
  onChange: (rows: FixtureTypeRow[]) => void;
  errors?: FixtureTypeErrors | undefined;
}) {
  // Until the user toggles it, the section follows the list, which may load after mounting.
  const [openChoice, setOpenChoice] = useState<boolean | undefined>(void 0);
  const hasErrors = Boolean(errors?.list) || Boolean(errors?.rows.some(Boolean));
  const isOpen = hasErrors || (openChoice ?? rows.length > 0);
  const atLimit = rows.length >= MAX_CONNECTOR_FIXTURE_TYPES;

  const change = (next: FixtureTypeRow[]) => {
    setOpenChoice(true);
    onChange(next);
  };
  const update = (index: number, row: FixtureTypeRow) =>
    change(rows.map((current, at) => (at === index ? row : current)));

  return (
    <Collapsible.Root
      open={isOpen}
      onOpenChange={({ open }) => setOpenChoice(open)}
      data-testid="fixture-types-section"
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
          Fixture types
        </Text>
        {rows.length > 0 && <Badge size="sm">{rows.length}</Badge>}
      </Collapsible.Trigger>
      <Collapsible.Content>
        <VStack align="stretch" gap={3} paddingTop={3}>
          <Text fontSize="sm" color="fg.muted">
            {HELP_TEXT}
          </Text>
          {rows.length === 0 && (
            <Text fontSize="sm" color="fg.subtle" data-testid="fixture-types-empty">
              No fixture types yet.
            </Text>
          )}
          {rows.map((row, index) => (
            // Rows are addressed by position: a name is empty while it is typed.
            <FixtureTypeRowFields
              key={index}
              index={index}
              row={row}
              error={errors?.rows[index]}
              onUpdate={(next) => update(index, next)}
              onRemove={() => change(rows.filter((_, at) => at !== index))}
            />
          ))}
          {errors?.list && (
            <Text fontSize="xs" color="fg.error" role="alert" data-testid="fixture-types-error">
              {errors.list}
            </Text>
          )}
          <HStack gap={3}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={atLimit}
              onClick={() => change([...rows, BLANK_FIXTURE_TYPE_ROW])}
              data-testid="add-fixture-type-button"
            >
              <Plus size={14} />
              Fixture type
            </Button>
            {atLimit && (
              <Text fontSize="xs" color="fg.muted">
                A connector declares at most {MAX_CONNECTOR_FIXTURE_TYPES} fixture types.
              </Text>
            )}
          </HStack>
        </VStack>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

function FixtureTypeRowFields({
  index,
  row,
  error,
  onUpdate,
  onRemove,
}: {
  index: number;
  row: FixtureTypeRow;
  error: string | undefined;
  onUpdate: (row: FixtureTypeRow) => void;
  onRemove: () => void;
}) {
  const label = `Fixture type ${index + 1}`;
  return (
    <VStack
      align="stretch"
      gap={2}
      padding={3}
      borderWidth="1px"
      borderRadius="md"
      data-testid={`fixture-type-${index}`}
    >
      <HStack gap={2}>
        <Input
          value={row.name}
          onChange={(event) => onUpdate({ ...row, name: event.target.value })}
          placeholder="users"
          size="sm"
          fontFamily="mono"
          flex={1}
          aria-label={`${label} name`}
          data-testid={`fixture-type-name-${index}`}
        />
        <SegmentedControl
          size="sm"
          aria-label={`${label}: one entity or a list`}
          value={row.list ? "list" : "single"}
          onValueChange={({ value }) => {
            if (value) onUpdate({ ...row, list: value === "list" });
          }}
          items={KIND_ITEMS}
        />
        <Tooltip content="Remove fixture type" positioning={{ placement: "top" }}>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            colorPalette="gray"
            color="fg.subtle"
            onClick={onRemove}
            aria-label={`Remove ${label.toLowerCase()}`}
            data-testid={`remove-fixture-type-${index}`}
          >
            <X size={14} />
          </Button>
        </Tooltip>
      </HStack>
      <Input
        value={row.description}
        onChange={(event) => onUpdate({ ...row, description: event.target.value })}
        placeholder="What one of these is"
        size="sm"
        aria-label={`${label} description`}
        data-testid={`fixture-type-description-${index}`}
      />
      <Box data-testid={`fixture-type-schema-${index}`}>
        <HttpBodyCodeEditor
          value={row.schemaText}
          onChange={(schemaText) => onUpdate({ ...row, schemaText })}
          language="json"
        />
      </Box>
      {error && (
        <Text
          fontSize="xs"
          color="fg.error"
          role="alert"
          data-testid={`fixture-type-error-${index}`}
        >
          {error}
        </Text>
      )}
    </VStack>
  );
}
