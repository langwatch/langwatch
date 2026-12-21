/**
 * When a batch runs and what one judged item is, part of the batch level: the period, the item and
 * one line saying when it runs over which window.
 * @see modules/monitor/specs/online-evaluation-editor-batch-level.feature
 */
import { HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import { monitorBatchPeriodOf, type MonitorBatchPeriod } from "@langwatch/monitor-contract";

import {
  BATCH_PERIOD_OPTIONS,
  batchHintOf,
  isBatchPeriod,
  viewerTimeZone,
  type BatchSchedule,
} from "../../model/online-evaluation-batch.ts";
import type { EditorLevel } from "../../model/online-evaluation-query-words.ts";

const ITEMS = [
  { value: "trace", label: "Trace" },
  { value: "conversation", label: "Conversation" },
];

function isItem(value: string | null): value is EditorLevel {
  return value === "trace" || value === "conversation";
}

/** The selected segment: none for a cron the editor does not offer. */
function periodValueOf(cron: string): string {
  const period = monitorBatchPeriodOf(cron);
  return period === "custom" ? "" : period;
}

export function BatchPeriodPicker({
  schedule,
  onChange,
}: {
  schedule: BatchSchedule;
  onChange: (period: MonitorBatchPeriod) => void;
}) {
  return (
    <SegmentedControl
      size="xs"
      aria-label="Runs"
      items={[...BATCH_PERIOD_OPTIONS]}
      value={periodValueOf(schedule.cron)}
      onValueChange={({ value }) => {
        if (isBatchPeriod(value)) onChange(value);
      }}
      data-testid="batch-period"
    />
  );
}

export function BatchItemPicker({
  item,
  onChange,
}: {
  item: EditorLevel;
  onChange: (item: EditorLevel) => void;
}) {
  return (
    <SegmentedControl
      size="xs"
      aria-label="Judges each"
      items={ITEMS}
      value={item}
      onValueChange={({ value }) => {
        if (isItem(value)) onChange(value);
      }}
      data-testid="batch-item"
    />
  );
}

export function BatchHint({ schedule }: { schedule: BatchSchedule }) {
  return (
    <Text textStyle="xs" color="fg.subtle" data-testid="batch-hint">
      {batchHintOf({ schedule, viewerZone: viewerTimeZone() })}
    </Text>
  );
}

/** The batch settings in the level token's popover: the period, the item and the hint. */
export function BatchControls({
  schedule,
  item,
  onPeriodChange,
  onItemChange,
}: {
  schedule: BatchSchedule;
  item: EditorLevel;
  onPeriodChange: (period: MonitorBatchPeriod) => void;
  onItemChange: (item: EditorLevel) => void;
}) {
  return (
    <VStack align="stretch" gap={2} data-testid="batch-controls">
      <HStack gap={2} justify="space-between">
        <Text textStyle="xs" color="fg.muted">
          Runs
        </Text>
        <BatchPeriodPicker schedule={schedule} onChange={onPeriodChange} />
      </HStack>
      <HStack gap={2} justify="space-between">
        <Text textStyle="xs" color="fg.muted">
          Judges each
        </Text>
        <BatchItemPicker item={item} onChange={onItemChange} />
      </HStack>
      <BatchHint schedule={schedule} />
    </VStack>
  );
}
