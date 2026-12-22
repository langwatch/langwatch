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
 * A judge's answers and which of them count as a fail (failOn, ADR-238). A category judge lists
 * its own answers, proposed from the prompt. A score judge has none (score-range.tsx). Skipping
 * is no answer, so a line under them says when it happens.
 */
import { proposeJudgeAnswers } from "@langwatch/evaluator-contract";
import { Plus, Sparkles, X } from "lucide-react";
import { useState } from "react";

import {
  answersOf,
  judgePromptText,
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
      height="24px"
      borderRadius="full"
      bg={isFail ? "red.subtle" : "green.subtle"}
      color={isFail ? "red.fg" : "green.fg"}
      data-testid={`answer-${answer}`}
    >
      <Button
        size="sm"
        variant="plain"
        height="24px"
        paddingX={2.5}
        paddingY={1}
        textStyle="xs"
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
  const proposed = isCategory ? proposeJudgeAnswers({ prompt: judgePromptText(judge) }) : [];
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
        <Text textStyle="xs" color="fg.subtle" data-testid="answers-skip-note">
          A trace with nothing to judge, such as an empty one, is skipped: it counts as neither a
          pass nor a fail.
        </Text>
      </VStack>
    </FieldGroup>
  );
}
