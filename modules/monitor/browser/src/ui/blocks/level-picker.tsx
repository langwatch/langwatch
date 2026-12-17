/**
 * The level an online evaluation runs at. The editor writes trace-level evaluations; the
 * conversation and batch levels are shown but not offered yet.
 */
import { SegmentedControl } from "@langwatch/design-system/segmented-control";

const LEVELS = [
  { value: "trace", label: "Trace" },
  { value: "conversation", label: "Conversation", disabled: true },
  { value: "batch", label: "Batch", disabled: true },
];

export function LevelPicker() {
  return <SegmentedControl size="sm" aria-label="Level" items={LEVELS} value="trace" />;
}
