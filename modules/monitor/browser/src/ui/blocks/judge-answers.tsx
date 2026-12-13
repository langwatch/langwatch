import {
  Button,
  Field,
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
 * aid; a score judge has a range and no failing answers.
 */
import { proposeJudgeAnswers } from "@langwatch/evaluator-contract";
import { Plus, Sparkles, X } from "lucide-react";
import { useId, useState } from "react";

import {
  answersOf,
  withCategories,
  withFailOnToggled,
  type JudgeDraft,
} from "../../model/online-evaluation-judge.ts";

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
      borderWidth="1px"
      borderRadius="full"
      borderColor={isFail ? "border.error" : "border"}
      bg={isFail ? "bg.error" : "bg.subtle"}
      data-testid={`answer-${answer}`}
    >
      <Button
        size="xs"
        variant="plain"
        color={isFail ? "fg.error" : "fg"}
        aria-pressed={isFail}
        aria-label={`${answer}: ${isFail ? "counts as a fail" : "does not count as a fail"}`}
        onClick={onToggle}
      >
        {answer}
      </Button>
      {onRemove && (
        <IconButton size="2xs" variant="plain" aria-label={`Remove ${answer}`} onClick={onRemove}>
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
  const errorId = useId();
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
    <Field.Root invalid={!!error}>
      <Field.Label>Result</Field.Label>
      <VStack align="stretch" gap={2} width="full">
        <Wrap gap={2} aria-describedby={error ? errorId : undefined} data-testid="judge-answers">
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
        <Text textStyle="xs" color="fg.muted">
          Click an answer to mark it. Red counts as a fail in alerts and the pass rate.
        </Text>
      </VStack>
      {error && <Field.ErrorText id={errorId}>{error}</Field.ErrorText>}
    </Field.Root>
  );
}

export function ScoreRange({
  judge,
  onChange,
  error,
}: {
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  error?: string | undefined;
}) {
  if (judge.resultType !== "score") return null;
  const setBound = (key: "scoreMin" | "scoreMax", text: string) => {
    const value = Number(text);
    if (text.trim() !== "" && Number.isFinite(value)) onChange({ ...judge, [key]: value });
  };
  return (
    <Field.Root invalid={!!error}>
      <Field.Label>Score range</Field.Label>
      <HStack gap={2}>
        <Input
          size="sm"
          width="90px"
          type="number"
          aria-label="Lowest score"
          defaultValue={judge.scoreMin}
          onChange={(event) => setBound("scoreMin", event.target.value)}
        />
        <Text textStyle="sm" color="fg.muted">
          to
        </Text>
        <Input
          size="sm"
          width="90px"
          type="number"
          aria-label="Highest score"
          defaultValue={judge.scoreMax}
          onChange={(event) => setBound("scoreMax", event.target.value)}
        />
      </HStack>
      {error ? (
        <Field.ErrorText>{error}</Field.ErrorText>
      ) : (
        <Field.HelperText>A score judge records its score and never fails a run.</Field.HelperText>
      )}
    </Field.Root>
  );
}
