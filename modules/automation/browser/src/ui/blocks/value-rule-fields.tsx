/** The When row of a value statement: line, window, minimum results and cooldown. */
import {
  isBatchAlertRule,
  type ValueAlertRule,
  type WindowedValueAlertRule,
} from "@langwatch/automation-contract";
import { HStack, Text } from "@langwatch/design-system/primitives";

import { VALUE_WINDOWS_MINUTES } from "../../model/statement-trigger-draft.ts";
import { windowWords } from "../../model/trigger-condition-words.ts";
import { InlinePicker, NumberDraftInput } from "./follow-up-controls.tsx";

const OPERATORS = [
  { value: "gt", label: "goes above" },
  { value: "gte", label: "reaches" },
  { value: "lt", label: "drops under" },
  { value: "lte", label: "is at or under" },
  { value: "eq", label: "equals" },
] as const;

function wholeCount(typed: number): number {
  return Math.max(0, Math.round(typed));
}

export function ValueRuleFields({
  rule,
  onChange,
}: {
  rule: ValueAlertRule;
  onChange: (rule: ValueAlertRule) => void;
}) {
  const windowed = isBatchAlertRule(rule) ? undefined : rule;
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
      <NumberDraftInput
        label="Threshold"
        value={rule.threshold}
        width="80px"
        onChange={(threshold) => onChange({ ...rule, threshold })}
      />
      {windowed && (
        <InlinePicker
          label="over"
          value={String(windowed.timePeriod)}
          options={VALUE_WINDOWS_MINUTES.map((minutes) => ({
            value: String(minutes),
            label: windowWords(minutes),
          }))}
          onChange={(minutes) => onChange({ ...windowed, timePeriod: Number(minutes) })}
        />
      )}
      {windowed && <WindowedLimits rule={windowed} onChange={onChange} />}
    </HStack>
  );
}

/** A batch alert fires once per settled batch, so it has no minimum or cooldown to set. */
function WindowedLimits({
  rule,
  onChange,
}: {
  rule: WindowedValueAlertRule;
  onChange: (rule: ValueAlertRule) => void;
}) {
  return (
    <HStack gap={1.5}>
      <Text as="span" textStyle="xs" color="fg.muted">
        at least
      </Text>
      <NumberDraftInput
        label="Minimum results"
        value={rule.minResults}
        width="64px"
        normalise={wholeCount}
        onChange={(minResults) => onChange({ ...rule, minResults })}
      />
      <Text as="span" textStyle="xs" color="fg.muted">
        results, then wait
      </Text>
      <NumberDraftInput
        label="Cooldown minutes"
        value={rule.cooldownMinutes}
        width="64px"
        normalise={wholeCount}
        onChange={(cooldownMinutes) => onChange({ ...rule, cooldownMinutes })}
      />
      <Text as="span" textStyle="xs" color="fg.muted">
        min before firing again
      </Text>
    </HStack>
  );
}
