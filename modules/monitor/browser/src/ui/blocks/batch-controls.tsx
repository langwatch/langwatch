/**
 * When a batch runs and what one judged item is, part of the batch level: the period, the item and
 * one line saying when it runs over which window.
 * @see modules/monitor/specs/online-evaluation-editor-batch-level.feature
 */
import { HStack, NativeSelect, Text, VStack } from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import type { MonitorBatchPeriod } from "@langwatch/monitor-contract";

import {
  BATCH_PERIOD_OPTIONS,
  WEEKDAY_OPTIONS,
  WINDOW_DAY_OPTIONS,
  batchHintOf,
  batchPeriodOf,
  parseBatchSlot,
  hourOptionsOf,
  isBatchPeriod,
  viewerTimeZone,
  windowDaysOf,
  type BatchSchedule,
  type BatchSlot,
} from "../../model/online-evaluation-batch.ts";
import type { EditorLevel } from "../../model/online-evaluation-query-words.ts";
import { SettingRow } from "../elements/setting-row.tsx";

const ITEMS = [
  { value: "trace", label: "Trace" },
  { value: "conversation", label: "Conversation" },
];

function isItem(value: string | null): value is EditorLevel {
  return value === "trace" || value === "conversation";
}

/** The selected segment: none for a cron the editor does not offer. */
function periodValueOf(cron: string): string {
  const period = batchPeriodOf(cron);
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

function SlotSelect({
  label,
  value,
  options,
  onChange,
  testId,
}: {
  label: string;
  value: number;
  options: readonly { value: number; label: string }[];
  onChange: (value: number) => void;
  testId: string;
}) {
  return (
    <NativeSelect.Root size="xs" width="auto">
      <NativeSelect.Field
        aria-label={label}
        value={String(value)}
        onChange={(event) => onChange(Number(event.target.value))}
        data-testid={testId}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect.Field>
      <NativeSelect.Indicator />
    </NativeSelect.Root>
  );
}

/** The window lengths offered, with the current one kept when it is not among them. */
function windowOptionsOf(schedule: BatchSchedule) {
  const current = windowDaysOf(schedule);
  const days = WINDOW_DAY_OPTIONS.includes(current)
    ? WINDOW_DAY_OPTIONS
    : [...WINDOW_DAY_OPTIONS, current].toSorted((a, b) => a - b);
  return days.map((value) => ({
    value,
    label: value === 1 ? "the day before" : `the ${value} days before`,
  }));
}

/**
 * The day, hour and window of a daily or weekly batch, each editable: "on Tuesday at 16:00, over
 * the week before". An hourly batch and a cron the editor does not offer show none.
 */
export function BatchSlotPickers({
  schedule,
  onSlotChange,
  onWindowDaysChange,
}: {
  schedule: BatchSchedule;
  onSlotChange: (slot: Partial<BatchSlot>) => void;
  onWindowDaysChange: (windowDays: number) => void;
}) {
  const slot = parseBatchSlot(schedule.cron);
  if (!slot || slot.period === "hourly") return null;
  return (
    <HStack gap={1.5} flexWrap="wrap" data-testid="batch-slot">
      {slot.period === "weekly" && (
        <>
          <Text textStyle="xs" color="fg.muted">
            on
          </Text>
          <SlotSelect
            label="Weekday"
            value={slot.weekday}
            options={WEEKDAY_OPTIONS}
            onChange={(weekday) => onSlotChange({ weekday })}
            testId="batch-weekday"
          />
        </>
      )}
      <Text textStyle="xs" color="fg.muted">
        at
      </Text>
      <SlotSelect
        label="Hour"
        value={slot.hour}
        options={hourOptionsOf(slot.minute)}
        onChange={(hour) => onSlotChange({ hour })}
        testId="batch-hour"
      />
      <Text textStyle="xs" color="fg.muted">
        over
      </Text>
      <SlotSelect
        label="Window"
        value={windowDaysOf(schedule)}
        options={windowOptionsOf(schedule)}
        onChange={onWindowDaysChange}
        testId="batch-window"
      />
    </HStack>
  );
}

/** The schedule in words, only where the pickers miss some of it: no slot, or another timezone. */
export function BatchHint({ schedule }: { schedule: BatchSchedule }) {
  const viewerZone = viewerTimeZone();
  const slot = parseBatchSlot(schedule.cron);
  if (slot && slot.period !== "hourly" && schedule.timezone === viewerZone) return null;
  return (
    <Text textStyle="xs" color="fg.subtle" data-testid="batch-hint">
      {batchHintOf({ schedule, viewerZone })}
    </Text>
  );
}

/** The batch settings in the level token's popover: the period, the item and the hint. */
export function BatchControls({
  schedule,
  item,
  onPeriodChange,
  onSlotChange,
  onWindowDaysChange,
  onItemChange,
}: {
  schedule: BatchSchedule;
  item: EditorLevel;
  onPeriodChange: (period: MonitorBatchPeriod) => void;
  onSlotChange: (slot: Partial<BatchSlot>) => void;
  onWindowDaysChange: (windowDays: number) => void;
  onItemChange: (item: EditorLevel) => void;
}) {
  const slot = parseBatchSlot(schedule.cron);
  const hasSlot = slot !== undefined && slot.period !== "hourly";
  return (
    <VStack align="stretch" gap={2.5} data-testid="batch-controls">
      <SettingRow label="Runs">
        <BatchPeriodPicker schedule={schedule} onChange={onPeriodChange} />
      </SettingRow>
      {hasSlot && (
        <SettingRow label="When">
          <BatchSlotPickers
            schedule={schedule}
            onSlotChange={onSlotChange}
            onWindowDaysChange={onWindowDaysChange}
          />
        </SettingRow>
      )}
      <SettingRow label="Judges each">
        <BatchItemPicker item={item} onChange={onItemChange} />
      </SettingRow>
      <BatchHint schedule={schedule} />
    </VStack>
  );
}
