/** The When row of a value statement: line, window, minimum results and cooldown. */
import type { ValueAlertRule } from "@langwatch/automation-contract";
import { HStack, Input, Text } from "@langwatch/design-system/primitives";

import { VALUE_WINDOWS_MINUTES } from "../../model/statement-trigger-draft.ts";
import { windowWords } from "../../model/trigger-condition-words.ts";
import { InlinePicker } from "./follow-up-controls.tsx";

const OPERATORS = [
  { value: "gt", label: "goes above" },
  { value: "gte", label: "reaches" },
  { value: "lt", label: "drops under" },
  { value: "lte", label: "is at or under" },
  { value: "eq", label: "equals" },
] as const;

function NumberField({
  label,
  value,
  width,
  onChange,
}: {
  label: string;
  value: number;
  width: string;
  onChange: (value: number) => void;
}) {
  return (
    <Input
      size="xs"
      width={width}
      inputMode="decimal"
      aria-label={label}
      defaultValue={String(value)}
      onChange={(event) => {
        const typed = Number(event.target.value);
        if (event.target.value.trim() !== "" && Number.isFinite(typed)) onChange(typed);
      }}
    />
  );
}

export function ValueRuleFields({
  rule,
  onChange,
}: {
  rule: ValueAlertRule;
  onChange: (rule: ValueAlertRule) => void;
}) {
  return (
    <HStack gap={3} flexWrap="wrap" data-testid="value-rule">
      <InlinePicker
        label="When the value"
        value={rule.operator}
        options={OPERATORS}
        onChange={(operator) =>
          onChange({ ...rule, operator: operator as ValueAlertRule["operator"] })
        }
      />
      <NumberField
        label="Threshold"
        value={rule.threshold}
        width="80px"
        onChange={(threshold) => onChange({ ...rule, threshold })}
      />
      <InlinePicker
        label="over"
        value={String(rule.timePeriod)}
        options={VALUE_WINDOWS_MINUTES.map((minutes) => ({
          value: String(minutes),
          label: windowWords(minutes),
        }))}
        onChange={(minutes) => onChange({ ...rule, timePeriod: Number(minutes) })}
      />
      <HStack gap={1.5}>
        <Text as="span" textStyle="xs" color="fg.muted">
          at least
        </Text>
        <NumberField
          label="Minimum results"
          value={rule.minResults}
          width="64px"
          onChange={(minResults) =>
            onChange({ ...rule, minResults: Math.max(0, Math.round(minResults)) })
          }
        />
        <Text as="span" textStyle="xs" color="fg.muted">
          results, then wait
        </Text>
        <NumberField
          label="Cooldown minutes"
          value={rule.cooldownMinutes}
          width="64px"
          onChange={(cooldownMinutes) =>
            onChange({ ...rule, cooldownMinutes: Math.max(0, Math.round(cooldownMinutes)) })
          }
        />
        <Text as="span" textStyle="xs" color="fg.muted">
          min before firing again
        </Text>
      </HStack>
    </HStack>
  );
}
