/**
 * The Variables view: the level, the filters as chips and what the judge reads as rows, each
 * edited with the same controls as the Plain words tokens.
 */
import {
  Box,
  Button,
  Grid,
  HStack,
  IconButton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Switch } from "@langwatch/design-system/switch";
import {
  ArrowRight,
  GitBranch,
  MessageSquare,
  MessageSquareText,
  Plus,
  ScrollText,
  SquareTerminal,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { useUpstreamEvaluations } from "../../behavior/use-upstream-evaluations.ts";
import {
  conditionLabel,
  conditionWords,
  readSpanOutput,
  SPAN_OUTPUT_SOURCE,
  variableSource,
  withCondition,
  withoutCondition,
  withoutVariable,
  withSpanOutputVariable,
  withVariable,
  type QueryParts,
  type QueryVariable,
  type VariableSourceKey,
} from "../../model/online-evaluation-query-words.ts";
import { ROW_COLUMNS } from "../elements/editor-row.tsx";
import { ConditionPopover } from "./condition-popover.tsx";
import { LevelPicker } from "./level-picker.tsx";
import { VariableMenu } from "./variable-menu.tsx";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <Text textStyle="xs" color="fg.muted" paddingTop={1.5}>
        {label}
      </Text>
      <Box minWidth={0}>{children}</Box>
    </>
  );
}

/** One filter chip: its words open the condition's popover, the cross removes it. */
function FilterChip({
  parts,
  index,
  disabled,
  onChange,
}: {
  parts: QueryParts;
  index: number;
  disabled: boolean;
  onChange: (parts: QueryParts) => void;
}) {
  const { nameOf } = useUpstreamEvaluations();
  const condition = parts.conditions[index];
  if (!condition) return null;
  const label = conditionLabel(condition, nameOf);
  return (
    <HStack
      gap={0}
      borderWidth="1px"
      borderColor="border"
      borderRadius="md"
      bg="bg.panel"
      data-testid={`variables-filter-${index}`}
    >
      <ConditionPopover
        condition={condition}
        disabled={disabled}
        onSave={(next) => onChange(withCondition({ parts, condition: next, index }))}
        onRemove={() => onChange(withoutCondition({ parts, index }))}
        trigger={
          <Button
            size="xs"
            variant="ghost"
            fontWeight="normal"
            title={conditionWords(condition) ? undefined : condition.text}
          >
            {label}
          </Button>
        }
      />
      <IconButton
        size="xs"
        variant="ghost"
        aria-label={`Remove ${label}`}
        disabled={disabled}
        onClick={() => onChange(withoutCondition({ parts, index }))}
      >
        <X size={12} />
      </IconButton>
    </HStack>
  );
}

const SOURCE_ICON: Record<VariableSourceKey, LucideIcon> = {
  input: MessageSquare,
  output: MessageSquareText,
  trace: ScrollText,
  tools: Wrench,
};

/** One variable row in the variables grid: its name, where it reads from, and remove. */
function VariableRow({
  variable,
  disabled,
  onRemove,
}: {
  variable: QueryVariable;
  disabled: boolean;
  onRemove: () => void;
}) {
  const spanOutput = readSpanOutput(variable.expression);
  const named = spanOutput ? undefined : variableSource(variable);
  const source = spanOutput
    ? {
        label: SPAN_OUTPUT_SOURCE.label,
        detail: `${spanOutput.spanName} › ${spanOutput.path}`,
      }
    : named;
  const Icon = named ? SOURCE_ICON[named.key] : SquareTerminal;
  return (
    <Box display="contents" data-testid={`variables-row-${variable.name}`}>
      <VariableName name={variable.name} />
      <Box color="fg.subtle">
        <ArrowRight size={14} />
      </Box>
      <HStack
        minWidth={0}
        gap={2}
        height="30px"
        borderWidth="1px"
        borderColor="border"
        borderRadius="md"
        bg="bg.panel"
        paddingX={2.5}
      >
        <Box color="fg.subtle" flexShrink={0}>
          <Icon size={14} />
        </Box>
        {source ? (
          <>
            <Text textStyle="sm" whiteSpace="nowrap">
              {source.label}
            </Text>
            <Text textStyle="xs" color="fg.subtle" truncate>
              {source.detail}
            </Text>
          </>
        ) : (
          <Text textStyle="xs" fontFamily="mono" truncate title={variable.expression}>
            {variable.expression}
          </Text>
        )}
      </HStack>
      <IconButton
        size="xs"
        variant="ghost"
        aria-label={`Remove ${variable.name}`}
        disabled={disabled}
        onClick={onRemove}
      >
        <X size={12} />
      </IconButton>
    </Box>
  );
}

/** The variable name as the prompt writes it. */
function VariableName({ name }: { name: string }) {
  return (
    <Text
      as="span"
      justifySelf="start"
      fontFamily="mono"
      textStyle="xs"
      fontWeight="semibold"
      color="orange.fg"
      bg="orange.subtle"
      borderRadius="sm"
      paddingX={1}
      whiteSpace="nowrap"
    >{`{{${name}}}`}</Text>
  );
}

/** A variable the result this query runs after hands the judge, with no query column to remove. */
function UpstreamVariableRow({
  name,
  label,
  detail,
}: {
  name: string;
  label: string;
  detail: string;
}) {
  return (
    <Box display="contents" data-testid={`variables-row-${name}`}>
      <VariableName name={name} />
      <Box color="fg.subtle">
        <ArrowRight size={14} />
      </Box>
      <HStack
        minWidth={0}
        gap={2}
        height="30px"
        borderWidth="1px"
        borderColor="border"
        borderRadius="md"
        bg="bg.subtle"
        paddingX={2.5}
      >
        <Box color="fg.subtle" flexShrink={0}>
          <GitBranch size={14} />
        </Box>
        <Text textStyle="sm" whiteSpace="nowrap">
          {label}
        </Text>
        <Text textStyle="xs" color="fg.subtle" truncate>
          {detail}
        </Text>
      </HStack>
      <Box />
    </Box>
  );
}

/** A dashed add button for the end of a row; an element, so a popover trigger can wrap it. */
function addButton({
  label,
  disabled,
  testId,
}: {
  label: string;
  disabled: boolean;
  testId: string;
}) {
  return (
    <Button
      size="xs"
      variant="outline"
      borderStyle="dashed"
      fontWeight="normal"
      color="fg.muted"
      disabled={disabled}
      data-testid={testId}
    >
      <Plus size={12} />
      {label}
    </Button>
  );
}

/** The Only when row: every filter as a chip, then Add filter. */
function FilterChips({
  parts,
  disabled,
  onChange,
}: {
  parts: QueryParts;
  disabled: boolean;
  onChange: (parts: QueryParts) => void;
}) {
  return (
    <HStack gap={2} flexWrap="wrap" data-testid="variables-filters">
      {parts.conditions.length === 0 && (
        <Text textStyle="sm" color="fg.subtle" paddingY={1}>
          Every trace
        </Text>
      )}
      {parts.conditions.map((condition, index) => (
        <FilterChip
          key={`${index}:${condition.text}`}
          parts={parts}
          index={index}
          disabled={disabled}
          onChange={onChange}
        />
      ))}
      <ConditionPopover
        disabled={disabled}
        onSave={(condition) => onChange(withCondition({ parts, condition }))}
        trigger={addButton({ label: "Add filter", disabled, testId: "variables-add-filter" })}
      />
    </HStack>
  );
}

export function QueryVariablesRows({
  parts,
  isEditable,
  onChange,
  isQueryShown,
  onQueryShownChange,
  upstreamNames = [],
}: {
  parts: QueryParts;
  isEditable: boolean;
  onChange: (parts: QueryParts) => void;
  /** Whether the statement shows under the rows; the switch sits next to Add variable. */
  isQueryShown?: boolean;
  onQueryShownChange?: (isShown: boolean) => void;
  /** The evaluations this query runs after, whose result the judge reads (ADR-254). */
  upstreamNames?: readonly string[];
}) {
  const upstream = upstreamNames.join(", ");
  const disabled = !isEditable;

  return (
    <Grid templateColumns={ROW_COLUMNS} columnGap={3} rowGap={2.5} alignItems="start">
      <Row label="Level">
        <LevelPicker />
      </Row>
      <Row label="Only when">
        <FilterChips parts={parts} disabled={disabled} onChange={onChange} />
      </Row>
      <Row label="Variables">
        <VStack align="stretch" gap={2} data-testid="variables-list">
          <Grid
            templateColumns="max-content auto minmax(0, 1fr) auto"
            columnGap={3}
            rowGap={2}
            alignItems="center"
          >
            {parts.variables.map((variable, index) => (
              <VariableRow
                key={`${index}:${variable.name}`}
                variable={variable}
                disabled={disabled}
                onRemove={() => onChange(withoutVariable({ parts, index }))}
              />
            ))}
            {upstream && (
              <>
                <UpstreamVariableRow
                  name="upstream_result"
                  label="Answer"
                  detail={`from ${upstream}`}
                />
                <UpstreamVariableRow
                  name="upstream_details"
                  label="Details"
                  detail={`from ${upstream}`}
                />
              </>
            )}
          </Grid>
          <HStack justify="space-between" gap={2}>
            <VariableMenu
              disabled={disabled}
              onPick={(source) => onChange(withVariable({ parts, source }))}
              onPickSpanOutput={(words) => onChange(withSpanOutputVariable({ parts, words }))}
              trigger={addButton({
                label: "Add variable",
                disabled,
                testId: "variables-add-variable",
              })}
            />
            {onQueryShownChange && (
              <Switch
                size="sm"
                colorPalette="green"
                checked={isQueryShown === true}
                onCheckedChange={({ checked }) => onQueryShownChange(checked)}
                inputProps={{ "data-testid": "variables-show-query" }}
              >
                <Text as="span" textStyle="xs" color="fg.muted">
                  Show query
                </Text>
              </Switch>
            )}
          </HStack>
        </VStack>
      </Row>
    </Grid>
  );
}
