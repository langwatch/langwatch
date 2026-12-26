/**
 * A judge's answers and which of them count as a fail (failOn, ADR-238). A category judge lists
 * its own answers, proposed from the prompt. A score judge has none (score-range.tsx).
 */
import { Button, IconButton, Input, Text, VStack, Wrap } from "@langwatch/design-system/primitives";
import { proposeJudgeAnswers } from "@langwatch/evaluator-contract";
import { Plus, Sparkles } from "lucide-react";
import { useState } from "react";

import {
  answersOf,
  judgePromptText,
  withCategories,
  withFailOnToggled,
  type JudgeDraft,
} from "../../model/online-evaluation-judge.ts";
import { AnswerChip } from "../elements/answer-chip.tsx";
import { FieldGroup } from "../elements/field-group.tsx";

/** A pass or fail judge answers true or false; the form reads them as the result type does. */
const PASS_FAIL_WORDS: Readonly<Record<string, string>> = { true: "Pass", false: "Fail" };
/** What its question asks for, said when true is a fail, so no red chip reads Pass. */
const TRUE_FALSE_WORDS: Readonly<Record<string, string>> = { true: "True", false: "False" };

/** A category judge's new answer, typed at the end of the ones it has. */
function NewAnswer({ onAdd }: { onAdd: (name: string) => void }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const name = draft.trim();
    if (!name) return;
    onAdd(name);
    setDraft("");
  };
  return (
    <>
      <Input
        height="22px"
        width="124px"
        paddingX={2.5}
        borderRadius="full"
        borderStyle="dashed"
        textStyle="xs"
        placeholder="Add an answer"
        aria-label="New answer"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            add();
          }
        }}
      />
      {draft.trim() !== "" && (
        <IconButton
          variant="ghost"
          width="22px"
          minWidth="22px"
          height="22px"
          borderRadius="full"
          aria-label="Add"
          onClick={add}
        >
          <Plus size={13} />
        </IconButton>
      )}
    </>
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
  if (judge.resultType === "score") return null;
  const answers = answersOf(judge);
  const isCategory = judge.resultType === "category";
  const proposed = isCategory ? proposeJudgeAnswers({ prompt: judgePromptText(judge) }) : [];
  const canPropose = proposed.length > 0 && proposed.join("\n") !== answers.join("\n");
  const words = judge.failOn.includes("true") ? TRUE_FALSE_WORDS : PASS_FAIL_WORDS;
  const without = (answer: string) => answers.filter((name) => name !== answer);

  return (
    <FieldGroup label="Result" error={error}>
      <VStack align="start" gap={1.5} width="full">
        <Wrap gap={1.5} minHeight="28px" alignItems="center" data-testid="judge-answers">
          {answers.map((answer) => (
            <AnswerChip
              key={answer}
              label={isCategory ? answer : (words[answer] ?? answer)}
              tone={judge.failOn.includes(answer) ? "fail" : "pass"}
              testId={`answer-${answer}`}
              onToggle={() => onChange(withFailOnToggled(judge, answer))}
              onRemove={
                isCategory ? () => onChange(withCategories(judge, without(answer))) : undefined
              }
            />
          ))}
          {isCategory && (
            <NewAnswer onAdd={(name) => onChange(withCategories(judge, [...answers, name]))} />
          )}
        </Wrap>
        {canPropose && (
          <Button
            size="2xs"
            variant="ghost"
            color="fg.muted"
            marginLeft={-1.5}
            onClick={() => onChange(withCategories(judge, proposed))}
            data-testid="propose-answers"
          >
            <Sparkles size={12} />
            <Text as="span" truncate>
              Use the answers in the prompt: {proposed.join(", ")}
            </Text>
          </Button>
        )}
      </VStack>
    </FieldGroup>
  );
}
