import {
  Badge,
  Button,
  Field,
  HStack,
  IconButton,
  Input,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
/**
 * A decision model judge's extra questions, asked in the same request as its verdict, and the
 * reasons it picks from when a run fails (ADR-240). Yes or no questions are edited here; a
 * question of another shape is kept as saved and can only be removed.
 */
import { DECISION_QUESTIONS_MAX, DECISION_REASONS_MAX } from "@langwatch/evaluator-contract";
import { Plus, X } from "lucide-react";

import {
  isEditableQuestion,
  nextQuestionId,
  type JudgeDraft,
} from "../../model/online-evaluation-judge.ts";

export function DecisionQuestions({
  judge,
  onChange,
  error,
}: {
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  error?: string | undefined;
}) {
  const { questions } = judge;
  const setInstructions = (index: number, instructions: string) =>
    onChange({
      ...judge,
      questions: questions.map((question, at) =>
        at === index ? { ...question, instructions } : question,
      ),
    });
  const remove = (index: number) =>
    onChange({ ...judge, questions: questions.filter((_question, at) => at !== index) });
  const add = () =>
    onChange({
      ...judge,
      questions: [
        ...questions,
        { id: nextQuestionId(questions), kind: "boolean", instructions: "" },
      ],
    });

  return (
    <Field.Root invalid={!!error}>
      <Field.Label>Also ask</Field.Label>
      <VStack align="stretch" gap={2} width="full" data-testid="decision-questions">
        {questions.map((question, index) =>
          isEditableQuestion(question) ? (
            <HStack key={question.id} align="start" gap={2}>
              <Textarea
                size="sm"
                rows={2}
                autoresize
                aria-label={`Question ${index + 1}`}
                placeholder="A yes or no question, such as: Did the agent ask for the order number?"
                value={question.instructions}
                onChange={(event) => setInstructions(index, event.target.value)}
              />
              <IconButton
                size="sm"
                variant="ghost"
                aria-label={`Remove question ${index + 1}`}
                onClick={() => remove(index)}
              >
                <X size={14} />
              </IconButton>
            </HStack>
          ) : (
            <HStack
              key={question.id}
              gap={2}
              borderWidth="1px"
              borderRadius="md"
              padding={2}
              data-testid={`kept-question-${question.id}`}
            >
              <Badge size="sm">{question.kind === "score" ? "Score" : "Category"}</Badge>
              <Text textStyle="sm" flex={1} lineClamp={2}>
                {question.instructions}
              </Text>
              <Text textStyle="xs" color="fg.muted" whiteSpace="nowrap">
                Kept as saved
              </Text>
              <IconButton
                size="sm"
                variant="ghost"
                aria-label={`Remove question ${index + 1}`}
                onClick={() => remove(index)}
              >
                <X size={14} />
              </IconButton>
            </HStack>
          ),
        )}
        {questions.length < DECISION_QUESTIONS_MAX && (
          <Button size="xs" variant="ghost" alignSelf="start" onClick={add}>
            <Plus size={14} /> Add question
          </Button>
        )}
      </VStack>
      {error ? (
        <Field.ErrorText>{error}</Field.ErrorText>
      ) : (
        <Field.HelperText>
          Asked in the same request; the answers are kept in the result details and never change the
          verdict.
        </Field.HelperText>
      )}
    </Field.Root>
  );
}

export function DecisionReasons({
  judge,
  onChange,
  error,
}: {
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  error?: string | undefined;
}) {
  if (judge.resultType === "score") return null;
  const { reasons } = judge;
  const set = (index: number, name: string) =>
    onChange({ ...judge, reasons: reasons.map((reason, at) => (at === index ? name : reason)) });

  return (
    <Field.Root invalid={!!error}>
      <Field.Label>Reasons on fail</Field.Label>
      <VStack align="stretch" gap={2} width="full" data-testid="decision-reasons">
        {reasons.map((reason, index) => (
          <HStack key={index} gap={2}>
            <Input
              size="sm"
              aria-label={`Reason ${index + 1}`}
              placeholder="such as wrong_order_status"
              value={reason}
              onChange={(event) => set(index, event.target.value)}
            />
            <IconButton
              size="sm"
              variant="ghost"
              aria-label={`Remove reason ${index + 1}`}
              onClick={() =>
                onChange({ ...judge, reasons: reasons.filter((_reason, at) => at !== index) })
              }
            >
              <X size={14} />
            </IconButton>
          </HStack>
        ))}
        {reasons.length < DECISION_REASONS_MAX && (
          <Button
            size="xs"
            variant="ghost"
            alignSelf="start"
            onClick={() => onChange({ ...judge, reasons: [...reasons, ""] })}
          >
            <Plus size={14} /> Add reason
          </Button>
        )}
      </VStack>
      {error ? (
        <Field.ErrorText>{error}</Field.ErrorText>
      ) : (
        <Field.HelperText>
          Read only when a run fails and stored as its reason. "other" is always offered.
        </Field.HelperText>
      )}
    </Field.Root>
  );
}
