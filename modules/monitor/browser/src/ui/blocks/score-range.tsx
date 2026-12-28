/** A score judge's range; it records its score and never fails a run (ADR-238). */
import { HStack, Text } from "@langwatch/design-system/primitives";
import type { JudgeDraft } from "@langwatch/monitor-contract/draft";

import { FieldGroup } from "../elements/field-group.tsx";
import { NumberBox } from "../elements/number-box.tsx";

/** The bound a text stands for; one that is no number yet leaves the last one. */
function readBound(text: string): number | undefined {
  const value = Number(text);
  return text.trim() !== "" && Number.isFinite(value) ? value : undefined;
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
  return (
    <FieldGroup label="Score range" error={error}>
      <HStack gap={2}>
        <NumberBox
          size="xs"
          width="64px"
          textAlign="center"
          fontVariantNumeric="tabular-nums"
          aria-label="Lowest score"
          value={judge.scoreMin}
          read={readBound}
          onChange={(scoreMin) => onChange({ ...judge, scoreMin })}
        />
        <Text textStyle="xs" color="fg.muted">
          to
        </Text>
        <NumberBox
          size="xs"
          width="64px"
          textAlign="center"
          fontVariantNumeric="tabular-nums"
          aria-label="Highest score"
          value={judge.scoreMax}
          read={readBound}
          onChange={(scoreMax) => onChange({ ...judge, scoreMax })}
        />
      </HStack>
    </FieldGroup>
  );
}
