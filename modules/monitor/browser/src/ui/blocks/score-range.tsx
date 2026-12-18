/** A score judge's range; it records its score and never fails a run (ADR-238). */
import { HStack, Input, Text } from "@langwatch/design-system/primitives";

import type { JudgeDraft } from "../../model/online-evaluation-judge.ts";
import { FieldGroup } from "../elements/field-group.tsx";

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
    <FieldGroup
      label="Score range"
      error={error}
      helper="A score judge records its score and never fails a trace."
    >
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
    </FieldGroup>
  );
}
