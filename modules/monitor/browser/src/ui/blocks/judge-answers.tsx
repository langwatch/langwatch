import {
  Button,
  HStack,
  IconButton,
  Input,
  Text,
  VStack,
  Wrap,
} from "@langwatch/design-system/primitives";
/**
 * A judge's answers and which of them count as a fail (failOn, ADR-238). Pass or fail always
 * offers true and false; a category judge lists its own answers, proposed from the prompt as an
 * aid. A score judge has no failing answers; its range is score-range.tsx.
 */
import { proposeJudgeAnswers } from "@langwatch/evaluator-contract";
import { Plus, Sparkles, X } from "lucide-react";
import { useState } from "react";

import {
  answersOf,
  withCategories,
  withFailOnToggled,
  type JudgeDraft,
} from "../../model/online-evaluation-judge.ts";
import { FieldGroup } from "../elements/field-group.tsx";

function AnswerToggle({
  answer,
  isFail,
  onToggle,
  onRemove,
}: {
  answer: string;
  isFail: boolean;
  onToggle: () => void;
  onRemove?: (() => void) | undefined;
}) {
  return (
    <HStack
      gap={0}
      height="28px"
      borderRadius="full"
      bg={isFail ? "red.subtle" : "green.subtle"}
      color={isFail ? "red.fg" : "green.fg"}
      data-testid={`answer-${answer}`}
    >
      <Button
        size="sm"
        variant="plain"
        height="28px"
        paddingX={3}
        paddingY={1}
        textStyle="sm"
        color="inherit"
        fontWeight="medium"
        aria-pressed={isFail}
        aria-label={`${answer}: ${isFail ? "counts as a fail" : "does not count as a fail"}`}
        onClick={onToggle}
      >
        {answer}
      </Button>
      {onRemove && (
        <IconButton
          size="2xs"
          variant="plain"
          color="inherit"
          marginLeft={-2}
          aria-label={`Remove ${answer}`}
          onClick={onRemove}
        >
          <X size={12} />
        </IconButton>
      )}
    </HStack>
  );
}

/** A trace the judge could not read gets no answer: it counts as neither a pass nor a fail. */
function SkipChip() {
  return (
    <Text
      as="span"
      display="inline-flex"
      alignItems="center"
      height="28px"
      paddingX={3}
      borderRadius="full"
      borderWidth="1px"
      borderStyle="dashed"
      borderColor="border.emphasized"
      textStyle="sm"
      fontWeight="medium"
      color="fg.subtle"
      title="A skipped trace counts as neither a pass nor a fail"
      data-testid="answer-skip"
    >
      Skip
    </Text>
  );
}

export function JudgeAnswers({
  judge,
  onChange,
  error,
}: {
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  error?: string | undefined;
}) {
  const [draft, setDraft] = useState("");
  if (judge.resultType === "score") return null;
  const answers = answersOf(judge);
  const isCategory = judge.resultType === "category";
  const addAnswer = () => {
    const name = draft.trim();
    if (!name) return;
    onChange(withCategories(judge, [...answers, name]));
    setDraft("");
  };
  const proposed = isCategory ? proposeJudgeAnswers({ prompt: judge.prompt }) : [];
  const canPropose = proposed.length > 0 && proposed.join("\n") !== answers.join("\n");

  return (
    <FieldGroup label="Result" error={error}>
      <VStack align="stretch" gap={2} width="full">
        <Wrap gap={1.5} alignItems="center" data-testid="judge-answers">
          {answers.map((answer) => (
            <AnswerToggle
              key={answer}
              answer={answer}
              isFail={judge.failOn.includes(answer)}
              onToggle={() => onChange(withFailOnToggled(judge, answer))}
              onRemove={
                isCategory
                  ? () =>
                      onChange(
                        withCategories(
                          judge,
                          answers.filter((name) => name !== answer),
                        ),
                      )
                  : undefined
              }
            />
          ))}
          {answers.length > 0 && <SkipChip />}
          {isCategory && answers.length === 0 && (
            <Text textStyle="sm" color="fg.muted">
              No answers yet.
            </Text>
          )}
        </Wrap>
        {isCategory && (
          <HStack gap={2}>
            <Input
              size="sm"
              maxWidth="220px"
              placeholder="Add an answer"
              aria-label="New answer"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addAnswer();
                }
              }}
            />
            <Button size="sm" variant="outline" onClick={addAnswer} disabled={!draft.trim()}>
              <Plus size={14} /> Add
            </Button>
            {canPropose && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onChange(withCategories(judge, proposed))}
                data-testid="propose-answers"
              >
                <Sparkles size={14} /> Use the answers in the prompt: {proposed.join(", ")}
              </Button>
            )}
          </HStack>
        )}
        <Text textStyle="xs" color="fg.subtle">
          Click an answer to switch it between pass and fail. Red answers count as fails in alerts
          and the pass rate.
        </Text>
      </VStack>
    </FieldGroup>
  );
}
