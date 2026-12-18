/**
 * The Plain words view: one sentence over the statement's parts. Each condition and variable is
 * a token that opens the same controls the Variables tab has; "+ condition" and "+ variable"
 * end the sentence.
 */
import { Popover } from "@langwatch/design-system/popover";
import { Button, Code, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { Fragment, type ReactNode } from "react";

import { useUpstreamEvaluations } from "../../behavior/use-upstream-evaluations.ts";
import {
  canHoldQueryResult,
  missingQueryResultWords,
} from "../../model/online-evaluation-deterministic.ts";
import type { SentenceReading } from "../../model/online-evaluation-judge.ts";
import {
  conditionLabel,
  conditionWords,
  variableLabel,
  variableSourceWords,
  withCondition,
  withoutCondition,
  withoutVariable,
  withSpanOutputVariable,
  withVariable,
  type QueryParts,
  type QueryVariable,
} from "../../model/online-evaluation-query-words.ts";
import { SentenceAddLink, SentenceToken } from "../elements/sentence-token.tsx";
import { ConditionPopover } from "./condition-popover.tsx";
import { LevelPicker } from "./level-picker.tsx";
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
  label = variableLabel(variable),
}: {
  variable: QueryVariable;
  disabled: boolean;
  onRemove: () => void;
  label?: string;
}) {
  const sourceWords = variableSourceWords(variable);
  return (
    <Popover.Root positioning={{ placement: "bottom-start" }} lazyMount unmountOnExit>
      <Popover.Trigger asChild disabled={disabled}>
        <SentenceToken type="button" data-testid={`plain-variable-${variable.name}`}>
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

/** The level token: "Every trace", opening the level picker. */
function LevelToken({ disabled }: { disabled: boolean }) {
  return (
    <Popover.Root positioning={{ placement: "bottom-start" }} lazyMount unmountOnExit>
      <Popover.Trigger asChild disabled={disabled}>
        <SentenceToken type="button" data-testid="plain-level">
          trace
        </SentenceToken>
      </Popover.Trigger>
      <Popover.Content width="auto" aria-label="Evaluation level">
        <Popover.Body padding={3}>
          <LevelPicker />
        </Popover.Body>
      </Popover.Content>
    </Popover.Root>
  );
}

/** One condition token, opening its popover; edits and removal print back into the parts. */
function ConditionToken({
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
  return (
    <ConditionPopover
      condition={condition}
      disabled={disabled}
      onSave={(next) => onChange(withCondition({ parts, condition: next, index }))}
      onRemove={() => onChange(withoutCondition({ parts, index }))}
      trigger={
        <SentenceToken
          type="button"
          data-testid={`plain-condition-${index}`}
          title={conditionWords(condition) ? undefined : condition.text}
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
}: {
  parts: QueryParts;
  isEditable: boolean;
  onChange: (parts: QueryParts) => void;
  /** How the sentence ends for the engine picked. */
  reading?: SentenceReading;
}) {
  const disabled = !isEditable;
  const conditions = parts.conditions.map((condition, index) => (
    <ConditionToken
      key={`${index}:${condition.text}`}
      parts={parts}
      index={index}
      disabled={disabled}
      onChange={onChange}
    />
  ));
  const variables = parts.variables.map((variable, index) => (
    <VariableToken
      key={`${index}:${variable.name}`}
      variable={variable}
      disabled={disabled}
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
      Every <LevelToken disabled={disabled} />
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
            onRemove={() => onChange(withoutVariable({ parts, index: columnIndex }))}
          />
        </>
      )}
      .
      <ConditionPopover
        disabled={disabled}
        onSave={(condition) => onChange(withCondition({ parts, condition }))}
        trigger={
          <SentenceAddLink type="button" disabled={disabled} data-testid="plain-add-condition">
            + condition
          </SentenceAddLink>
        }
      />
      <VariableMenu
        disabled={disabled}
        onPick={(source) => onChange(withVariable({ parts, source }))}
        onPickSpanOutput={(words) => onChange(withSpanOutputVariable({ parts, words }))}
        trigger={
          <SentenceAddLink type="button" disabled={disabled} data-testid="plain-add-variable">
            + variable
          </SentenceAddLink>
        }
      />
    </Text>
  );
}
