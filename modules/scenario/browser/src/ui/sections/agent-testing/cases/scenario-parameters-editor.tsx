/**
 * The scenario's parameters as rows: a name and a value per scalar, a JSON entity or list per
 * fixture, with the fields its connector's setup fills in shown under it.
 * @see specs/features/agent-testing/cases-table.feature
 */

import type { ConnectorFixtureType, FixtureJsonValue } from "@langwatch/agent-contract";
import { Card } from "@langwatch/design-system/card";
import { displayValue } from "@langwatch/design-system/json-value-text";
import { Menu } from "@langwatch/design-system/menu";
import {
  Badge,
  Box,
  Button,
  chakra,
  HStack,
  Input,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import type { ScenarioParameterDefinition } from "@langwatch/scenario-contract";
import { Plus, X } from "lucide-react";

import type { DeclaredParameter } from "../../../../behavior/suites/use-run-suite.ts";
import {
  type DeclaredFixtureType,
  draftFromJson,
  fieldTypeFor,
  type FixtureFieldStatus,
  fixtureFieldSources,
  type FixtureParameterRow,
  jsonFromDraft,
  newFixtureJson,
  type ParameterDraftProblem,
  parseFixtureJson,
  type ScalarParameterRow,
  type ScenarioParameterDraft,
  type ScenarioParameterRow,
  withFixtureField,
} from "../../../../model/agent-testing/cases/scenario-parameter-draft.ts";
import {
  DIALOG_FIELD_STYLE,
  FieldError,
} from "../../../elements/agent-testing/shared/dialog-fields.tsx";
import { ParameterLineField } from "../run-parameters/parameter-line-field.tsx";

const NAME_COLUMN_WIDTH = "150px";
const JSON_HEIGHT = { min: "60px", max: "240px" } as const;

/** What the editor changes: the rows, and the JSON view's text while it is open. */
export type ScenarioParametersUpdate = {
  parameters?: ScenarioParameterDraft;
  parametersJson?: string | null;
};

export function ScenarioParametersEditor({
  rows,
  json,
  onChange,
  problems,
  jsonProblem,
  fixtureTypes,
  existing,
  definitions,
}: {
  rows: ScenarioParameterDraft;
  /** The parameters as one JSON object while they are viewed that way; null shows the rows. */
  json: string | null;
  onChange: (update: ScenarioParametersUpdate) => void;
  /** What a save would refuse, read under the row it names. */
  problems: readonly ParameterDraftProblem[];
  /** Why the JSON view cannot go back to rows. */
  jsonProblem: string | undefined;
  /** The fixture types the project's connectors declare. */
  fixtureTypes: readonly DeclaredFixtureType[];
  /** What the stored scenario declares, for the type each scalar is read as. */
  existing: readonly ScenarioParameterDefinition[];
  /** The parameters the agents declare, which a scalar row's name and value offer. */
  definitions: readonly DeclaredParameter[];
}) {
  const setRow = (index: number, row: ScenarioParameterRow) =>
    onChange({ parameters: rows.map((current, at) => (at === index ? row : current)) });
  const removeRow = (index: number) =>
    onChange({ parameters: rows.filter((_, at) => at !== index) });
  const addRow = (row: ScenarioParameterRow) => onChange({ parameters: [...rows, row] });
  const problemsOf = (index: number) => problems.filter((problem) => problem.row === index);
  const typesNamed = (name: string) =>
    fixtureTypes.filter(({ type }) => type.name === name.trim()).map(({ type }) => type);

  return (
    <VStack align="stretch" gap={2} data-testid="scenario-parameters-editor">
      {json === null ? (
        rows.map((row, index) =>
          row.kind === "scalar" ? (
            <ScalarRow
              // Rows are addressed by position: a name is typed into the row and cannot key it.
              key={index}
              row={row}
              index={index}
              onChange={(next) => setRow(index, next)}
              onRemove={() => removeRow(index)}
              definitions={definitions}
              problems={problemsOf(index)}
            />
          ) : (
            <FixtureRow
              key={index}
              row={row}
              index={index}
              onChange={(next) => setRow(index, next)}
              onRemove={() => removeRow(index)}
              types={typesNamed(row.name)}
              problems={problemsOf(index)}
            />
          ),
        )
      ) : (
        <JsonView
          json={json}
          problem={jsonProblem}
          rowProblems={problems}
          rows={rows}
          onChange={(text) => {
            const read = draftFromJson(text);
            onChange({ parametersJson: text, ...(read.ok ? { parameters: read.draft } : {}) });
          }}
        />
      )}
      <ParametersToolbar
        isJsonView={json !== null}
        onAddScalar={() => addRow({ kind: "scalar", name: "", raw: "" })}
        onAddFixture={(type) =>
          addRow({ kind: "fixture", name: type?.name ?? "", json: newFixtureJson(type) })
        }
        fixtureTypes={fixtureTypes}
        jsonOfRows={json === null ? jsonFromDraft({ draft: rows, existing }) : undefined}
        canLeaveJson={jsonProblem === undefined}
        onToggleJson={(text) => onChange({ parametersJson: text })}
      />
      {json === null && <RowlessProblems problems={problems} />}
    </VStack>
  );
}

/** Problems about the parameters as a whole, which no row carries. */
function RowlessProblems({ problems }: { problems: readonly ParameterDraftProblem[] }) {
  const rowless = problems.filter((problem) => problem.row === undefined);
  if (rowless.length === 0) return null;
  return (
    <VStack align="stretch" gap={0} data-testid="case-parameters-problems">
      {rowless.map((problem, index) => (
        <FieldError key={index} message={problem.message} />
      ))}
    </VStack>
  );
}

/** One scalar: its name and its default, both offering what the agents declare. */
function ScalarRow({
  row,
  index,
  onChange,
  onRemove,
  definitions,
  problems,
}: {
  row: ScalarParameterRow;
  index: number;
  onChange: (row: ScalarParameterRow) => void;
  onRemove: () => void;
  definitions: readonly DeclaredParameter[];
  problems: readonly ParameterDraftProblem[];
}) {
  return (
    <VStack align="stretch" gap={0} data-testid={`case-parameter-${index}`}>
      <HStack gap={2} alignItems="flex-start">
        <ParameterLineField
          mode={{ kind: "name" }}
          flex={`0 0 ${NAME_COLUMN_WIDTH}`}
          placeholder="name"
          ariaLabel={`Parameter ${index + 1} name`}
          value={row.name}
          onChange={(name) => onChange({ ...row, name })}
          definitions={definitions}
          testId={`case-parameter-name-${index}`}
        />
        <ParameterLineField
          mode={{ kind: "value", name: row.name }}
          flex={1}
          minWidth={0}
          placeholder="default"
          ariaLabel={`Parameter ${index + 1} value`}
          value={row.raw}
          onChange={(raw) => onChange({ ...row, raw })}
          definitions={definitions}
          testId={`case-parameter-value-${index}`}
        />
        <RemoveRowButton label={`Remove parameter ${index + 1}`} onRemove={onRemove} />
      </HStack>
      <RowProblems index={index} problems={problems} />
    </VStack>
  );
}

/** One fixture: its entity type, whether it is a list, its JSON and the fields setup fills. */
function FixtureRow({
  row,
  index,
  onChange,
  onRemove,
  types,
  problems,
}: {
  row: FixtureParameterRow;
  index: number;
  onChange: (row: FixtureParameterRow) => void;
  onRemove: () => void;
  /** The declared types of this name; none for an undeclared fixture. */
  types: readonly ConnectorFixtureType[];
  problems: readonly ParameterDraftProblem[];
}) {
  const parsed = parseFixtureJson(row.json);
  const fieldType = parsed.ok ? fieldTypeFor({ value: parsed.value, types }) : undefined;
  const shape = shapeOf({ type: types[0], parsed: parsed.ok ? parsed.value : undefined });
  const invalid = problems.length > 0;

  return (
    <Card variant="nested" padding="sm">
      <VStack align="stretch" gap={1.5} data-testid={`case-fixture-${index}`}>
        <HStack gap={2}>
          <Input
            {...DIALOG_FIELD_STYLE}
            flex={`0 0 ${NAME_COLUMN_WIDTH}`}
            fontFamily="mono"
            textStyle="caption"
            placeholder="entity type"
            aria-label={`Fixture ${index + 1} name`}
            value={row.name}
            onChange={(event) => onChange({ ...row, name: event.target.value })}
            data-testid={`case-fixture-name-${index}`}
          />
          {shape && (
            <Badge size="sm" variant="subtle" data-testid={`case-fixture-shape-${index}`}>
              {shape}
            </Badge>
          )}
          <Box flex={1} />
          <RemoveRowButton label={`Remove fixture ${index + 1}`} onRemove={onRemove} />
        </HStack>
        <Textarea
          {...DIALOG_FIELD_STYLE}
          autoresize
          resize="none"
          rows={2}
          minHeight={JSON_HEIGHT.min}
          maxHeight={JSON_HEIGHT.max}
          fontFamily="mono"
          textStyle="caption"
          spellCheck={false}
          aria-label={`Fixture ${index + 1} JSON`}
          aria-invalid={invalid || undefined}
          value={row.json}
          onChange={(event) => onChange({ ...row, json: event.target.value })}
          data-testid={`case-fixture-json-${index}`}
        />
        {parsed.ok && fieldType && (
          <FixtureFieldLines
            index={index}
            entities={fixtureFieldSources({ value: parsed.value, type: fieldType })}
            list={fieldType.list}
            onAdd={({ entity, field, value }) => {
              const json = withFixtureField({ json: row.json, entity, field, value });
              if (json !== undefined) onChange({ ...row, json });
            }}
          />
        )}
        <RowProblems index={index} problems={problems} />
      </VStack>
    </Card>
  );
}

/** "list" or "single": the declared type says, else the JSON itself. */
function shapeOf({
  type,
  parsed,
}: {
  type: ConnectorFixtureType | undefined;
  parsed: unknown;
}): "list" | "single" | undefined {
  if (type) return type.list ? "list" : "single";
  if (parsed === undefined) return undefined;
  return Array.isArray(parsed) ? "list" : "single";
}

/** One line of fields per entity: set ones plain, unset ones greyed and clickable. */
function FixtureFieldLines({
  index,
  entities,
  list,
  onAdd,
}: {
  index: number;
  entities: FixtureFieldStatus[][];
  list: boolean;
  onAdd: (added: { entity: number; field: string; value: FixtureJsonValue }) => void;
}) {
  return (
    <VStack align="stretch" gap={0.5}>
      {entities.map((fields, entity) => (
        <HStack
          key={entity}
          gap={2}
          flexWrap="wrap"
          textStyle="micro"
          fontFamily="mono"
          data-testid={`case-fixture-fields-${index}-${entity}`}
        >
          {list && <Text color="fg.subtle">[{entity}]</Text>}
          {fields.map((status) => (
            <FixtureFieldChip
              key={status.field}
              status={status}
              testId={`case-fixture-field-${index}-${entity}-${status.field}`}
              onAdd={(value) => onAdd({ entity, field: status.field, value })}
            />
          ))}
        </HStack>
      ))}
    </VStack>
  );
}

/** What an unset field reads as, by where its value will come from. */
function unsetFieldText(status: FixtureFieldStatus): string {
  if (status.source === "default") {
    return `${status.field}: ${displayValue(status.value)} (default)`;
  }
  if (status.source === "setup") return `${status.field} (made by setup)`;
  return `${status.field} (required)`;
}

function FixtureFieldChip({
  status,
  testId,
  onAdd,
}: {
  status: FixtureFieldStatus;
  testId: string;
  onAdd: (value: FixtureJsonValue) => void;
}) {
  if (status.source === "scenario" || status.value === undefined) {
    return (
      <Text color="fg" data-source={status.source} data-testid={testId}>
        {status.field}
      </Text>
    );
  }
  const { value } = status;
  return (
    <chakra.button
      type="button"
      color={status.source === "missing" ? "red.fg" : "fg.subtle"}
      cursor="pointer"
      boxShadow="none"
      _hover={{ color: status.source === "missing" ? "red.fg" : "fg.muted" }}
      textDecoration={status.source === "missing" ? "underline" : undefined}
      title={`Add ${status.field} to the JSON`}
      data-source={status.source}
      data-testid={testId}
      onClick={() => onAdd(value)}
    >
      {unsetFieldText(status)}
    </chakra.button>
  );
}

/** The whole non-secret parameters as one JSON object. */
function JsonView({
  json,
  problem,
  rowProblems,
  rows,
  onChange,
}: {
  json: string;
  problem: string | undefined;
  rowProblems: readonly ParameterDraftProblem[];
  rows: ScenarioParameterDraft;
  onChange: (text: string) => void;
}) {
  const named = (entry: ParameterDraftProblem) => {
    const name = entry.row === undefined ? undefined : rows[entry.row]?.name;
    return name ? `${name}: ${entry.message}` : entry.message;
  };
  return (
    <Box>
      <Textarea
        {...DIALOG_FIELD_STYLE}
        autoresize
        resize="none"
        rows={4}
        minHeight={JSON_HEIGHT.min}
        maxHeight="400px"
        fontFamily="mono"
        textStyle="caption"
        spellCheck={false}
        aria-label="Parameters JSON"
        aria-invalid={problem !== undefined || rowProblems.length > 0 || undefined}
        value={json}
        onChange={(event) => onChange(event.target.value)}
        data-testid="case-parameters-json"
      />
      <Box data-testid="case-parameters-json-error">
        <FieldError message={problem} />
        {problem === undefined &&
          rowProblems.map((entry, index) => <FieldError key={index} message={named(entry)} />)}
      </Box>
      <Text marginTop={1} textStyle="micro" color="fg.muted">
        A null leaves a parameter without a default.
      </Text>
    </Box>
  );
}

/** Adds a scalar or a fixture, and switches between the rows and one JSON object. */
function ParametersToolbar({
  isJsonView,
  onAddScalar,
  onAddFixture,
  fixtureTypes,
  jsonOfRows,
  canLeaveJson,
  onToggleJson,
}: {
  isJsonView: boolean;
  onAddScalar: () => void;
  /** Adds a fixture of a declared type, or of a name typed by hand. */
  onAddFixture: (type: ConnectorFixtureType | undefined) => void;
  fixtureTypes: readonly DeclaredFixtureType[];
  /** The rows as one JSON object; absent while a fixture's JSON does not parse. */
  jsonOfRows: string | undefined;
  canLeaveJson: boolean;
  onToggleJson: (json: string | null) => void;
}) {
  return (
    <HStack gap={3}>
      {!isJsonView && (
        <>
          <AddButton
            label="Parameter"
            onClick={onAddScalar}
            testId="case-parameters-add-parameter"
          />
          <AddFixtureMenu fixtureTypes={fixtureTypes} onAdd={onAddFixture} />
        </>
      )}
      <Box flex={1} />
      {isJsonView ? (
        <ToolbarButton
          label="View as rows"
          disabled={!canLeaveJson}
          title={canLeaveJson ? undefined : "Fix the JSON to go back to rows"}
          onClick={() => onToggleJson(null)}
          testId="case-parameters-json-toggle"
        />
      ) : (
        <ToolbarButton
          label="View as JSON"
          disabled={jsonOfRows === undefined}
          title={jsonOfRows === undefined ? "Fix the fixture JSON first" : undefined}
          onClick={() => {
            if (jsonOfRows !== undefined) onToggleJson(jsonOfRows);
          }}
          testId="case-parameters-json-toggle"
        />
      )}
    </HStack>
  );
}

/** "+ Fixture": the types the connectors declare, the agent named where a name repeats. */
function AddFixtureMenu({
  fixtureTypes,
  onAdd,
}: {
  fixtureTypes: readonly DeclaredFixtureType[];
  onAdd: (type: ConnectorFixtureType | undefined) => void;
}) {
  const declaredCount = new Map<string, number>();
  for (const { type } of fixtureTypes) {
    declaredCount.set(type.name, (declaredCount.get(type.name) ?? 0) + 1);
  }
  return (
    <Menu.Root positioning={{ placement: "bottom-start" }}>
      <Menu.Trigger asChild>
        <Button
          size="xs"
          variant="ghost"
          paddingX={1.5}
          color="fg.muted"
          fontWeight="medium"
          data-testid="case-parameters-add-fixture"
        >
          <Plus size={12} />
          Fixture
        </Button>
      </Menu.Trigger>
      <Menu.Content>
        {fixtureTypes.map(({ agentName, type }, index) => (
          <Menu.Item
            key={`${agentName}-${type.name}`}
            value={`fixture-${index}`}
            data-testid={`case-parameters-fixture-option-${type.name}`}
            onClick={() => onAdd(type)}
          >
            {(declaredCount.get(type.name) ?? 0) > 1 ? `${type.name} · ${agentName}` : type.name}
          </Menu.Item>
        ))}
        <Menu.Item
          value="other"
          data-testid="case-parameters-fixture-option-other"
          onClick={() => onAdd(undefined)}
        >
          Other name
        </Menu.Item>
      </Menu.Content>
    </Menu.Root>
  );
}

/** "+ Parameter"; "+ Fixture" spells this button out so its menu trigger can lend it props. */
function AddButton({
  label,
  onClick,
  testId,
}: {
  label: string;
  onClick: () => void;
  testId: string;
}) {
  return (
    <Button
      size="xs"
      variant="ghost"
      paddingX={1.5}
      color="fg.muted"
      fontWeight="medium"
      onClick={onClick}
      data-testid={testId}
    >
      <Plus size={12} />
      {label}
    </Button>
  );
}

function ToolbarButton({
  label,
  disabled = false,
  title,
  onClick,
  testId,
}: {
  label: string;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
  testId: string;
}) {
  return (
    <chakra.button
      type="button"
      display="flex"
      alignItems="center"
      gap={1}
      textStyle="caption"
      fontWeight="medium"
      color="fg.muted"
      cursor={disabled ? "default" : "pointer"}
      boxShadow="none"
      _hover={disabled ? undefined : { color: "fg" }}
      _disabled={{ opacity: 0.5 }}
      disabled={disabled}
      title={title}
      onClick={onClick}
      data-testid={testId}
    >
      {label}
    </chakra.button>
  );
}

function RemoveRowButton({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <chakra.button
      type="button"
      display="flex"
      alignItems="center"
      alignSelf="center"
      color="fg.muted"
      cursor="pointer"
      boxShadow="none"
      _hover={{ color: "red.fg" }}
      title="Remove"
      aria-label={label}
      onClick={onRemove}
    >
      <X size={13} />
    </chakra.button>
  );
}

/** What a save would refuse about one row, each problem on its own line. */
function RowProblems({
  index,
  problems,
}: {
  index: number;
  problems: readonly ParameterDraftProblem[];
}) {
  if (problems.length === 0) return null;
  return (
    <Box data-testid={`case-parameter-error-${index}`}>
      {problems.map((problem, at) => (
        <FieldError key={at} message={problem.message} />
      ))}
    </Box>
  );
}
