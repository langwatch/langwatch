/**
 * The level an online evaluation runs at: each trace, each conversation once it ends, or a batch
 * of either on a schedule.
 */
import { SegmentedControl } from "@langwatch/design-system/segmented-control";

import type { LevelChoice } from "../../model/online-evaluation-query-words.ts";

const LEVELS = [
  { value: "trace", label: "Trace" },
  { value: "conversation", label: "Conversation" },
  { value: "batch", label: "Batch" },
];

function isLevelChoice(value: string | null): value is LevelChoice {
  return value === "trace" || value === "conversation" || value === "batch";
}

export function LevelPicker({
  level,
  onChange,
}: {
  level: LevelChoice;
  onChange: (level: LevelChoice) => void;
}) {
  return (
    <SegmentedControl
      size="sm"
      aria-label="Level"
      items={LEVELS}
      value={level}
      onValueChange={({ value }) => {
        if (isLevelChoice(value)) onChange(value);
      }}
      data-testid="level-picker"
    />
  );
}
