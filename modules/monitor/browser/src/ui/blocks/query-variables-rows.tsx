/**
 * The Variables view: the level and, for a conversation, when it ends; the filters as chips and
 * what the judge reads on the shared variable mapping rows, where a name and its source change.
 */
import { Box, Button, HStack, IconButton, Text, VStack } from "@langwatch/design-system/primitives";
import { VariablesSection } from "@langwatch/design-system/variable-mapping";
import type { AvailableSource } from "@langwatch/design-system/variable-mapping";
import {
  conditionLabel,
  type EditorLevel,
  parseConditionWords,
  type QueryParts,
  withCondition,
  withoutCondition,
  withSpanOutputVariable,
  withVariable,
} from "@langwatch/monitor-contract/draft";
import { MessagesSquare, Plus, ScrollText, X } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { useUpstreamEvaluations } from "../../behavior/use-upstream-evaluations.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import {
  expressionOfMapping,
  NO_PROJECT_FIELDS,
  partsFromRowNames,
  type ProjectFields,
  variableMappingOf,
  variableMappingSourcesOf,
  UPSTREAM_VARIABLE_NAMES,
  withMappedVariable,
  withVariableExpression,
} from "../../model/online-evaluation-variable-mapping.ts";
import { ROW_CONTROLS, ROW_LABEL_FLEX, ROW_LAYOUT } from "../elements/editor-row.tsx";
import { UnreadVariableNote } from "../elements/unread-variable-note.tsx";
import {
  BatchHint,
  BatchItemPicker,
  BatchPeriodPicker,
  BatchSlotPickers,
} from "./batch-controls.tsx";
import { ConditionPopover } from "./condition-popover.tsx";
import { EndRuleControls } from "./end-rule-controls.tsx";
import { LevelPicker } from "./level-picker.tsx";
import {
  endsConversationOf,
  isConversationLevel,
  levelChoiceOf,
  TRACE_LEVEL,
  type LevelSettingsValue,
} from "./level-settings.tsx";
import { VariableMenu } from "./variable-menu.tsx";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box {...ROW_LAYOUT}>
      <Text flex={ROW_LABEL_FLEX} textStyle="xs" color="fg.muted" paddingTop={1.5}>
        {label}
      </Text>
      <Box {...ROW_CONTROLS}>{children}</Box>
    </Box>
  );
}

/** One filter chip: its words open the condition's popover, the cross removes it. */
function FilterChip({
  parts,
  index,
  disabled,
  onChange,
  levelSettings,
}: {
  parts: QueryParts;
  index: number;
  disabled: boolean;
  onChange: (parts: QueryParts) => void;
  levelSettings: LevelSettingsValue;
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
        scope={levelSettings.level}
        onEnds={endsConversationOf({
          settings: levelSettings,
          keep: withoutCondition({ parts, index }),
        })}
        onSave={(next) => onChange(withCondition({ parts, condition: next, index }))}
        onRemove={() => onChange(withoutCondition({ parts, index }))}
        trigger={
          <Button
            size="xs"
            variant="ghost"
            fontWeight="normal"
            title={parseConditionWords(condition) ? undefined : condition.text}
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

/** The upstream evaluation's answer and details, read by the judge under fixed names. */
const UPSTREAM_VARIABLES = [
  { identifier: "upstream_result", type: "str" },
  { identifier: "upstream_details", type: "str" },
] as const;

/** The variable rows on the shared mapping picker: rename a variable, or change what it reads. */
function VariableMappingRows({
  parts,
  disabled,
  onChange,
  level,
  upstream,
  sources,
  unreadNames,
  onReadVariable,
}: {
  /** The variables the judge's prompt never names, marked under their rows. */
  unreadNames: readonly string[];
  onReadVariable: ((name: string) => void) | undefined;
  parts: QueryParts;
  disabled: boolean;
  onChange: (parts: QueryParts) => void;
  level: EditorLevel;
  upstream: string;
  sources: AvailableSource[];
}) {
  const [problem, setProblem] = useState<string | undefined>();
  const errorId = useId();
  const reserved = upstream ? UPSTREAM_VARIABLE_NAMES : [];
  const mappings = Object.fromEntries(
    parts.variables.map((variable) => [variable.name, variableMappingOf({ variable, level })]),
  );
  const SourceIcon = level === "conversation" ? MessagesSquare : ScrollText;

  return (
    <VStack align="stretch" gap={2}>
      <Box data-testid="variables-mapping">
        <VariablesSection
          title="Variables"
          variables={parts.variables.map((variable) => ({
            identifier: variable.name,
            type: "str",
          }))}
          onChange={(rows) => {
            const renamed = partsFromRowNames({
              parts,
              names: rows.map((row) => row.identifier),
              reserved,
            });
            setProblem(renamed.problem);
            if (!renamed.problem) onChange(renamed.parts);
          }}
          mappings={mappings}
          onMappingChange={
            disabled
              ? undefined
              : (name, mapping) => {
                  const expression = expressionOfMapping({ mapping, level });
                  const isHeld = parts.variables.some((variable) => variable.name === name);
                  if (expression === undefined || !isHeld) return;
                  onChange(withVariableExpression({ parts, name, expression }));
                }
          }
          availableSources={sources}
          renderSourceIcon={() => <SourceIcon size={12} />}
          showTypes={false}
          nameBadges
          variableNotes={Object.fromEntries(
            unreadNames.map((name) => [
              name,
              <UnreadVariableNote key={name} name={name} onRead={onReadVariable} />,
            ]),
          )}
          hideTitle
          showAddButton={false}
          canAddRemove={!disabled}
          readOnly={disabled}
        />
      </Box>
      {problem && (
        <Text id={errorId} role="alert" textStyle="xs" color="fg.error">
          {problem}
        </Text>
      )}
      {upstream && (
        <Box data-testid="variables-upstream">
          <VariablesSection
            title={`From ${upstream}`}
            variables={[...UPSTREAM_VARIABLES]}
            onChange={() => undefined}
            mappings={{
              upstream_result: { type: "value", value: "Answer" },
              upstream_details: { type: "value", value: "Details" },
            }}
            showTypes={false}
            canAddRemove={false}
            readOnly
          />
        </Box>
      )}
    </VStack>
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

/** What an empty Only when row judges. */
function everyItemWordsOf({ level, isBatch }: { level: EditorLevel; isBatch: boolean }): string {
  if (isBatch)
    return level === "conversation"
      ? "Every conversation in the batch"
      : "Every trace in the batch";
  return level === "conversation" ? "Every ended conversation" : "Every trace";
}

/** The Only when row: every filter as a chip, then Add filter. */
function FilterChips({
  parts,
  disabled,
  onChange,
  levelSettings,
}: {
  parts: QueryParts;
  disabled: boolean;
  onChange: (parts: QueryParts) => void;
  levelSettings: LevelSettingsValue;
}) {
  const { level, isBatch } = levelSettings;
  return (
    <HStack gap={2} flexWrap="wrap" data-testid="variables-filters">
      {parts.conditions.length === 0 && (
        <Text textStyle="sm" color="fg.subtle" paddingY={1}>
          {everyItemWordsOf({ level, isBatch })}
        </Text>
      )}
      {parts.conditions.map((condition, index) => (
        <FilterChip
          key={`${index}:${condition.text}`}
          parts={parts}
          index={index}
          disabled={disabled}
          onChange={onChange}
          levelSettings={levelSettings}
        />
      ))}
      <ConditionPopover
        disabled={disabled}
        scope={level}
        onEnds={endsConversationOf({ settings: levelSettings, keep: parts })}
        onSave={(condition) => onChange(withCondition({ parts, condition }))}
        trigger={addButton({ label: "Add filter", disabled, testId: "variables-add-filter" })}
      />
    </HStack>
  );
}

export function QueryVariablesRows({
  parts,
  isEditable,
  isBeyondWords = false,
  onChange,
  upstreamNames = [],
  unreadNames = [],
  onReadVariable,
  levelSettings = TRACE_LEVEL,
  projectFields = NO_PROJECT_FIELDS,
}: {
  /** The variables the judge's prompt never names. */
  unreadNames?: readonly string[] | undefined;
  /** Writes a variable into the judge's prompt; absent where the prompt is not edited here. */
  onReadVariable?: ((name: string) => void) | undefined;
  parts: QueryParts;
  isEditable: boolean;
  /** Whether the query says more than `parts` hold: its filters and variables are not drawn. */
  isBeyondWords?: boolean;
  onChange: (parts: QueryParts) => void;
  /** The evaluations this query runs after, whose result the judge reads (ADR-254). */
  upstreamNames?: readonly string[];
  /** The level the statement runs at and, for a conversation, when it ends. */
  levelSettings?: LevelSettingsValue;
  /** The span names and metadata keys the project's traces carry, offered as fields. */
  projectFields?: ProjectFields;
}) {
  const upstream = upstreamNames.join(", ");
  const disabled = !isEditable;
  const { level } = levelSettings;
  const sources = variableMappingSourcesOf({
    level,
    fields: projectFields,
    offersSpanOutputs: useMonitorHost().isEditorEnabled() === true,
  });

  return (
    <VStack align="stretch" gap={2.5}>
      <Row label="Level">
        <LevelPicker
          level={levelChoiceOf(levelSettings)}
          onChange={(choice) => levelSettings.onLevelChange(choice)}
        />
      </Row>
      {levelSettings.isBatch && (
        <>
          <Row label="Runs">
            <VStack align="start" gap={1.5}>
              <BatchPeriodPicker
                schedule={levelSettings.schedule}
                onChange={levelSettings.onPeriodChange}
              />
              <BatchSlotPickers
                schedule={levelSettings.schedule}
                onSlotChange={levelSettings.onSlotChange}
                onWindowDaysChange={levelSettings.onWindowDaysChange}
              />
              <BatchHint schedule={levelSettings.schedule} />
            </VStack>
          </Row>
          <Row label="Judges each">
            <BatchItemPicker item={level} onChange={levelSettings.onBatchItemChange} />
          </Row>
        </>
      )}
      {isConversationLevel(levelSettings) && (
        <Row label="Ends when">
          <EndRuleControls
            endRule={levelSettings.endRule}
            onChange={levelSettings.onEndRuleChange}
            issues={levelSettings.endRuleIssues}
          />
        </Row>
      )}
      {!isBeyondWords && (
        <>
          <Row label="Only when">
            <FilterChips
              parts={parts}
              disabled={disabled}
              onChange={onChange}
              levelSettings={levelSettings}
            />
          </Row>
          <Row label="Variables">
            <VStack align="stretch" gap={2} data-testid="variables-list">
              <VariableMappingRows
                parts={parts}
                disabled={disabled}
                onChange={onChange}
                level={level}
                upstream={upstream}
                sources={sources}
                unreadNames={unreadNames}
                onReadVariable={onReadVariable}
              />
              <HStack justify="space-between" gap={2}>
                <VariableMenu
                  disabled={disabled}
                  level={level}
                  onPick={(source) => onChange(withVariable({ parts, source }))}
                  onPickSpanOutput={(words) =>
                    onChange(
                      withSpanOutputVariable({
                        parts,
                        words,
                        reserved: upstream ? UPSTREAM_VARIABLE_NAMES : [],
                      }),
                    )
                  }
                  sources={sources}
                  onPickMapping={(mapping) => {
                    const reserved = upstream ? UPSTREAM_VARIABLE_NAMES : [];
                    const next = withMappedVariable({ parts, mapping, level, reserved });
                    if (next === parts) return false;
                    onChange(next);
                    return true;
                  }}
                  trigger={addButton({
                    label: "Add variable",
                    disabled,
                    testId: "variables-add-variable",
                  })}
                />
              </HStack>
            </VStack>
          </Row>
        </>
      )}
    </VStack>
  );
}
