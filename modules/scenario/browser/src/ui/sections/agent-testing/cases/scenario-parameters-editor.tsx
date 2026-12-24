/**
 * The scenario's parameters as rows: a name and a value each. A value may be a whole JSON object
 * or list, so its field grows to fit it.
 * @see specs/features/agent-testing/cases-table.feature
 */

import {
  Box,
  Button,
  chakra,
  HStack,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import type { ScenarioParameterDefinition } from "@langwatch/scenario-contract";
import { Plus, X } from "lucide-react";

import type { DeclaredParameter } from "../../../../behavior/suites/use-run-suite.ts";
import {
  draftFromJson,
  jsonFromDraft,
  type ParameterDraftProblem,
  type ScenarioParameterDraft,
  type ScenarioParameterRow,
} from "../../../../model/agent-testing/cases/scenario-parameter-draft.ts";
import {
  DIALOG_FIELD_STYLE,
  FieldError,
} from "../../../elements/agent-testing/shared/dialog-fields.tsx";
import { ParameterLineField } from "../run-parameters/parameter-line-field.tsx";

const NAME_COLUMN_WIDTH = "150px";
const JSON_MIN_HEIGHT = "60px";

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
  /** What the stored scenario declares, for the type each row is read as. */
  existing: readonly ScenarioParameterDefinition[];
  /** The parameters the agents declare, which a row's name and value offer. */
  definitions: readonly DeclaredParameter[];
}) {
  const setRow = (index: number, row: ScenarioParameterRow) =>
    onChange({ parameters: rows.map((current, at) => (at === index ? row : current)) });
  const removeRow = (index: number) =>
    onChange({ parameters: rows.filter((_, at) => at !== index) });
  const addRow = (row: ScenarioParameterRow) => onChange({ parameters: [...rows, row] });
  const problemsOf = (index: number) => problems.filter((problem) => problem.row === index);

  return (
    <VStack align="stretch" gap={2} data-testid="scenario-parameters-editor">
      {json === null ? (
        rows.map((row, index) => (
          <DraftRow
            // Rows are addressed by position: a name is typed into the row and cannot key it.
            key={index}
            row={row}
            index={index}
            onChange={(next) => setRow(index, next)}
            onRemove={() => removeRow(index)}
            definitions={definitions}
            problems={problemsOf(index)}
          />
        ))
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
        onAddRow={() => addRow({ name: "", raw: "" })}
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

/** One parameter: its name and its default, both offering what the agents declare. */
function DraftRow({
  row,
  index,
  onChange,
  onRemove,
  definitions,
  problems,
}: {
  row: ScenarioParameterRow;
  index: number;
  onChange: (row: ScenarioParameterRow) => void;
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
          grows
        />
        <RemoveRowButton label={`Remove parameter ${index + 1}`} onRemove={onRemove} />
      </HStack>
      <RowProblems index={index} problems={problems} />
    </VStack>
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
        minHeight={JSON_MIN_HEIGHT}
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

/** Adds a row, and switches between the rows and one JSON object. */
function ParametersToolbar({
  isJsonView,
  onAddRow,
  jsonOfRows,
  canLeaveJson,
  onToggleJson,
}: {
  isJsonView: boolean;
  onAddRow: () => void;
  /** The rows as one JSON object; absent while a row's JSON does not parse. */
  jsonOfRows: string | undefined;
  canLeaveJson: boolean;
  onToggleJson: (json: string | null) => void;
}) {
  return (
    <HStack gap={3}>
      {!isJsonView && (
        <AddButton label="Parameter" onClick={onAddRow} testId="case-parameters-add-parameter" />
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
          title={jsonOfRows === undefined ? "Fix the row's JSON first" : undefined}
          onClick={() => {
            if (jsonOfRows !== undefined) onToggleJson(jsonOfRows);
          }}
          testId="case-parameters-json-toggle"
        />
      )}
    </HStack>
  );
}

/** "+ Parameter". */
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
