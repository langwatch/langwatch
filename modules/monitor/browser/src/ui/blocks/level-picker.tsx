/**
 * The level an online evaluation runs at: each trace, or each conversation once it ends. Batch
 * is shown and not offered.
 */
import { SegmentedControl } from "@langwatch/design-system/segmented-control";

import type { EditorLevel } from "../../model/online-evaluation-query-words.ts";

const LEVELS = [
  { value: "trace", label: "Trace" },
  { value: "conversation", label: "Conversation" },
  { value: "batch", label: "Batch", disabled: true },
];

function isEditorLevel(value: string | null): value is EditorLevel {
  return value === "trace" || value === "conversation";
}

export function LevelPicker({
  level,
  onChange,
}: {
  level: EditorLevel;
  onChange: (level: EditorLevel) => void;
}) {
  return (
    <SegmentedControl
      size="sm"
      aria-label="Level"
      items={LEVELS}
      value={level}
      onValueChange={({ value }) => {
        if (isEditorLevel(value)) onChange(value);
      }}
      data-testid="level-picker"
    />
  );
}
