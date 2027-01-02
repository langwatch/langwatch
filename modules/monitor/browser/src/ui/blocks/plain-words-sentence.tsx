/**
 * The Simple view: one sentence over the statement's parts. Each condition and variable is
 * a token that opens the same controls the Variables tab has; "Add condition" and "Add variable"
 * follow the sentence.
 */
import { Popover } from "@langwatch/design-system/popover";
import { Button, Code, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import {
  canHoldQueryResult,
  conditionLabel,
  describeVariableSource,
  type EditorLevel,
  isApplicationCondition,
  missingQueryResultWords,
  parseConditionWords,
  periodNounOf,
  type QueryParts,
  type QueryVariable,
  type SentenceReading,
  variableLabel,
  withCondition,
  withoutCondition,
  withoutVariable,
  withSpanOutputVariable,
  withVariable,
} from "@langwatch/monitor-contract/draft";
import { Plus } from "lucide-react";
import { Fragment, useId, useState, type ReactNode } from "react";

import { useUpstreamEvaluations } from "../../behavior/use-upstream-evaluations.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { NOTHING_LIT, type LitParts } from "../../model/online-evaluation-langy-edit.ts";
import {
  NO_PROJECT_FIELDS,
  variableMappingSourcesOf,
  withMappedVariable,
  type ProjectFields,
} from "../../model/online-evaluation-variable-mapping.ts";
import { SentenceAddLink, SentenceToken } from "../elements/sentence-token.tsx";
import { ConditionPopover } from "./condition-popover.tsx";
import {
  endsConversationOf,
  isConversationLevel,
  LevelSettings,
  TRACE_LEVEL,
  type LevelSettingsValue,
} from "./level-settings.tsx";
import { VariableMenu } from "./variable-menu.tsx";

function separatorBefore({ index, count }: { index: number; count: number }): string {
  if (index === 0) return "";
  return index === count - 1 ? " and " : ", ";
}

/** "a", "a and b", "a, b and c". */
function joined(items: readonly ReactNode[]): ReactNode {
  return items.map((item, index) => (
    <Fragment key={index}>
      {separatorBefore({ index, count: items.length })}
      {item}
    </Fragment>
  ));
}

function VariableToken({
  variable,
  disabled,
  onRemove,
  level,
  isLit,
  label = variableLabel(variable, level),
}: {
  variable: QueryVariable;
  disabled: boolean;
  onRemove: () => void;
  level: EditorLevel;
  /** Whether Langy just added it. */
  isLit: boolean;
  label?: string;
}) {
  const sourceWords = describeVariableSource(variable, level);
  return (
    <Popover.Root positioning={{ placement: "bottom-start" }} lazyMount unmountOnExit>
      <Popover.Trigger asChild disabled={disabled}>
        <SentenceToken
          type="button"
          data-lit={isLit || undefined}
          data-testid={`plain-variable-${variable.name}`}
        >
          {label}
        </SentenceToken>
      </Popover.Trigger>
      <Popover.Content width="340px" aria-label="Variable details">
        <Popover.Body padding={3}>
          <VStack align="stretch" gap={3}>
            <Text textStyle="xs" color="fg.muted" data-testid="variable-reads">
              The judge reads <Code fontSize="xs">{`{{${variable.name}}}`}</Code> from{" "}
              {sourceWords ? `${sourceWords}.` : ""}
            </Text>
            {!sourceWords && (
              <Code whiteSpace="pre-wrap" wordBreak="break-word" fontSize="xs" padding={2}>
                {variable.expression}
              </Code>
            )}
            <HStack justify="flex-end">
              <Button size="xs" variant="outline" onClick={onRemove}>
                Remove
              </Button>
            </HStack>
          </VStack>
        </Popover.Body>
      </Popover.Content>
    </Popover.Root>
  );
}

/**
 * The level token: "Every trace" or "Every ended conversation", opening the level settings. The
 * click that closes it reaches nothing behind it, and it hides once its word scrolls away.
 */
function LevelToken({
  settings,
  isOpen,
  onOpenChange,
  issueId,
}: {
  settings: LevelSettingsValue;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  /** The end rule issue line the closed token points to, when there is one. */
  issueId: string | undefined;
}) {
  return (
    <Popover.Root
      modal
      positioning={{ placement: "bottom-start", hideWhenDetached: true }}
      lazyMount
      unmountOnExit
      open={isOpen}
      onOpenChange={({ open }) => onOpenChange(open)}
    >
      <Popover.Trigger asChild>
        <SentenceToken
          type="button"
          aria-invalid={issueId ? true : undefined}
          aria-describedby={issueId}
          data-testid="plain-level"
        >
          {levelTokenWordsOf(settings)}
        </SentenceToken>
      </Popover.Trigger>
      <Popover.Content width="auto" aria-label="Evaluation level">
        <Popover.Body padding={3}>
          <LevelSettings settings={settings} />
        </Popover.Body>
      </Popover.Content>
    </Popover.Root>
  );
}

/** The level token's words: "trace", "conversation", or a batch's "day's traces". */
function levelTokenWordsOf(settings: LevelSettingsValue): string {
  if (!settings.isBatch) return settings.level;
  const items = settings.level === "conversation" ? "conversations" : "traces";
  return `${periodNounOf(settings.schedule)}'s ${items}`;
}

/** The end rule issues, for the closed level token to show; the open settings mark their fields. */
function closedEndRuleIssueOf(settings: LevelSettingsValue): string | undefined {
  const { endRuleIssues } = settings;
  if (!isConversationLevel(settings) || !endRuleIssues) return undefined;
  const { rule, quietMinutes, alsoEndsWhen } = endRuleIssues;
  const messages = [rule, quietMinutes, alsoEndsWhen].filter(Boolean);
  return messages.length > 0 ? messages.join(" ") : undefined;
}

/** One condition token, opening its popover; edits and removal print back into the parts. */
function ConditionToken({
  parts,
  index,
  disabled,
  onChange,
  levelSettings,
  lit,
}: {
  parts: QueryParts;
  index: number;
  disabled: boolean;
  onChange: (parts: QueryParts) => void;
  levelSettings: LevelSettingsValue;
  lit: LitParts;
}) {
  const { nameOf } = useUpstreamEvaluations();
  const condition = parts.conditions[index];
  if (!condition) return null;
  return (
    <ConditionPopover
      condition={condition}
      scope={levelSettings.level}
      disabled={disabled}
      onEnds={endsConversationOf({
        settings: levelSettings,
        keep: withoutCondition({ parts, index }),
      })}
      onSave={(next) => onChange(withCondition({ parts, condition: next, index }))}
      onRemove={() => onChange(withoutCondition({ parts, index }))}
      trigger={
        <SentenceToken
          type="button"
          data-lit={lit.conditions.has(condition.text) || undefined}
          data-testid={`plain-condition-${index}`}
          title={parseConditionWords(condition) ? undefined : condition.text}
        >
          {conditionLabel(condition, nameOf)}
        </SentenceToken>
      }
    />
  );
}

export function PlainWordsSentence({
  parts,
  isEditable,
  onChange,
  reading = { kind: "reads", words: "the judge reads" },
  levelSettings = TRACE_LEVEL,
  projectFields = NO_PROJECT_FIELDS,
  reservedNames = [],
  lit = NOTHING_LIT,
}: {
  parts: QueryParts;
  isEditable: boolean;
  onChange: (parts: QueryParts) => void;
  /** How the sentence ends for the engine picked. */
  reading?: SentenceReading;
  /** The level the statement runs at and, for a conversation, when it ends. */
  levelSettings?: LevelSettingsValue;
  /** The span names and metadata keys the project's traces carry, offered by Add variable. */
  projectFields?: ProjectFields;
  /** Names the judge already reads from the evaluation this one runs after. */
  reservedNames?: readonly string[];
  /** What Langy just added, drawn apart from the rest. */
  lit?: LitParts;
}) {
  const disabled = !isEditable;
  const { level } = levelSettings;
  const sources = variableMappingSourcesOf({
    level,
    fields: projectFields,
    offersSpanOutputs: useMonitorHost().isEditorEnabled() === true,
  });
  const [isLevelOpen, setIsLevelOpen] = useState(false);
  const endRuleIssueId = useId();
  const endRuleIssue = isLevelOpen ? undefined : closedEndRuleIssueOf(levelSettings);
  const tokens = parts.conditions.map((condition, index) => ({
    isApplication: isApplicationCondition(condition),
    token: (
      <ConditionToken
        key={`${index}:${condition.text}`}
        parts={parts}
        index={index}
        disabled={disabled}
        onChange={onChange}
        levelSettings={levelSettings}
        lit={lit}
      />
    ),
  }));
  // "from your live application" follows the item; every other condition follows "where".
  const traffic = tokens.filter(({ isApplication }) => isApplication).map(({ token }) => token);
  const conditions = tokens.filter(({ isApplication }) => !isApplication).map(({ token }) => token);
  const variables = parts.variables.map((variable, index) => (
    <VariableToken
      key={`${index}:${variable.name}`}
      variable={variable}
      disabled={disabled}
      level={level}
      isLit={lit.variables.has(variable.name)}
      onRemove={() => onChange(withoutVariable({ parts, index }))}
    />
  ));
  const columnIndex =
    reading.kind === "query"
      ? parts.variables.findIndex((variable) => variable.name === reading.column)
      : -1;
  const column = parts.variables[columnIndex];

  return (
    <Text
      as="div"
      textStyle="sm"
      lineHeight="1.85"
      color="fg.muted"
      data-testid="plain-words-sentence"
    >
      Every {isConversationLevel(levelSettings) && "ended "}
      <LevelToken
        settings={levelSettings}
        isOpen={isLevelOpen}
        onOpenChange={setIsLevelOpen}
        issueId={endRuleIssue ? endRuleIssueId : undefined}
      />
      {traffic.length > 0 && (
        <>
          {" "}
          {joined(traffic)}
          {(conditions.length > 0 || reading.kind === "query") && ","}
        </>
      )}
      {conditions.length > 0 && <> where {joined(conditions)}</>}
      {reading.kind === "reads" && variables.length > 0 && (
        <>
          , {reading.words} {joined(variables)}
        </>
      )}
      {reading.kind === "query" && column && !canHoldQueryResult(column.expression) && (
        <span data-testid="plain-missing-result">
          {missingQueryResultWords(reading.resultType)}
        </span>
      )}
      {reading.kind === "query" && column && canHoldQueryResult(column.expression) && (
        <>
          {reading.resultType === "score" ? " is scored by " : " is matched when "}
          <VariableToken
            variable={column}
            label={column.expression}
            disabled={disabled}
            level={level}
            isLit={lit.variables.has(column.name)}
            onRemove={() => onChange(withoutVariable({ parts, index: columnIndex }))}
          />
        </>
      )}
      .{" "}
      <ConditionPopover
        disabled={disabled}
        scope={level}
        onEnds={endsConversationOf({ settings: levelSettings, keep: parts })}
        onSave={(condition) => onChange(withCondition({ parts, condition }))}
        trigger={
          <SentenceAddLink
            type="button"
            aria-label="Add condition"
            disabled={disabled}
            data-testid="plain-add-condition"
          >
            <Plus size={12} />
            Condition
          </SentenceAddLink>
        }
      />{" "}
      <VariableMenu
        disabled={disabled}
        level={level}
        onPick={(source) => onChange(withVariable({ parts, source }))}
        onPickSpanOutput={(words) =>
          onChange(withSpanOutputVariable({ parts, words, reserved: reservedNames }))
        }
        sources={sources}
        onPickMapping={(mapping) => {
          const next = withMappedVariable({ parts, mapping, level, reserved: reservedNames });
          if (next === parts) return false;
          onChange(next);
          return true;
        }}
        trigger={
          <SentenceAddLink
            type="button"
            aria-label="Add variable"
            disabled={disabled}
            data-testid="plain-add-variable"
          >
            <Plus size={12} />
            Variable
          </SentenceAddLink>
        }
      />
      {endRuleIssue && (
        <Text
          id={endRuleIssueId}
          textStyle="xs"
          color="fg.error"
          role="alert"
          data-testid="plain-level-issue"
        >
          Ends when: {endRuleIssue}
        </Text>
      )}
    </Text>
  );
}
