/**
 * The range Test it and Backtest read, as a menu of presets and a custom start and end, and how
 * many examples of it one run takes.
 */
import { DateRangePicker } from "@langwatch/design-system/date-range-picker";
import { HStack, NativeSelect } from "@langwatch/design-system/primitives";

import {
  TEST_COUNTS,
  testCountOf,
  type TestCount,
  type TestRange,
  testRangeFieldsOf,
  testRangeLabelOf,
  testRangePresetsOf,
} from "../../model/online-evaluation-test-range.ts";

const COUNT = new Intl.NumberFormat("en-US");

export type TestRangeControlsProps = Readonly<{
  range: TestRange;
  onRangeChange: (range: TestRange) => void;
  /** Absent where a run takes the whole range, as topic clustering does. */
  count?: TestCount | undefined;
  onCountChange: (count: TestCount) => void;
  /** The counts the menu lists; a test's own unless a run may take more. */
  counts?: readonly TestCount[];
  /** Whether the range can be the latest batch, as a batch evaluation's default is. */
  hasLatestBatch?: boolean;
  /** What one example is called: "traces" or "conversations". */
  noun: string;
}>;

/** How many examples a run takes. */
export function TestCountSelect({
  count,
  counts = TEST_COUNTS,
  onCountChange,
  noun,
}: Readonly<{
  count: TestCount;
  counts?: readonly TestCount[] | undefined;
  onCountChange: (count: TestCount) => void;
  noun: string;
}>) {
  return (
    <NativeSelect.Root size="xs" width="auto">
      <NativeSelect.Field
        aria-label="How many to run on"
        bg="bg.panel"
        height={6}
        value={String(count)}
        onChange={(event) =>
          onCountChange(testCountOf({ value: event.target.value, fallback: count }))
        }
        data-testid="test-count"
      >
        {counts.map((option) => (
          <option key={option} value={option}>
            {COUNT.format(option)} {noun}
          </option>
        ))}
      </NativeSelect.Field>
      <NativeSelect.Indicator />
    </NativeSelect.Root>
  );
}

export function TestRangeControls({
  range,
  onRangeChange,
  count,
  onCountChange,
  counts,
  hasLatestBatch = false,
  noun,
}: TestRangeControlsProps) {
  const { start, end } = testRangeFieldsOf(range);
  return (
    <HStack gap={2} minWidth={0} flexWrap="wrap" data-testid="test-range-controls">
      <DateRangePicker
        presets={testRangePresetsOf({ hasLatestBatch })}
        {...(range.kind === "preset" ? { activePresetKey: range.key } : {})}
        startValue={start}
        endValue={end}
        triggerLabel={testRangeLabelOf(range)}
        onStartChange={(text) => onRangeChange({ kind: "custom", start: text, end })}
        onEndChange={(text) => onRangeChange({ kind: "custom", start, end: text })}
        onPresetSelect={(key) => onRangeChange({ kind: "preset", key })}
        size="xs"
        placement="bottom-start"
        triggerProps={{ bg: "bg.panel", "data-testid": "test-range" }}
      />
      {count !== undefined && (
        <TestCountSelect count={count} counts={counts} onCountChange={onCountChange} noun={noun} />
      )}
    </HStack>
  );
}
