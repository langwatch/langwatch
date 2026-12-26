/**
 * Only when: the conditions an online evaluation kept from its earlier setup, judged on top of
 * the query. Its own editor edits or removes them, an evaluator's page reads them; none adds one.
 * @see modules/monitor/specs/online-evaluation-editor-older-evaluations.feature
 */
import {
  Box,
  Button,
  HStack,
  IconButton,
  Input,
  NativeSelect,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { X } from "lucide-react";
import { useId } from "react";

import {
  conditionFieldOptions,
  conditionKeyLabel,
  conditionRuleOptions,
  conditionWordsOf,
  isRetiredConditionField,
  withConditionField,
  type ConditionsApply,
  type KeptCondition,
} from "../../model/online-evaluation-preconditions.ts";
import { MonitorLink } from "../elements/monitor-link.tsx";

function ConditionSelect({
  label,
  value,
  options,
  onChange,
  width,
  describedBy,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  width: string;
  /** The issue that names this select, which also marks it invalid; none when it is fine. */
  describedBy?: string;
}) {
  return (
    <NativeSelect.Root size="sm" width={width} flexShrink={0}>
      <NativeSelect.Field
        aria-label={label}
        aria-invalid={describedBy === undefined ? undefined : true}
        aria-describedby={describedBy}
        value={value}
        onChange={(event) => onChange(event.target.value)}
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

function ConditionRow({
  condition,
  position,
  errorId,
  onChange,
  onRemove,
}: {
  condition: KeptCondition;
  position: number;
  /** The id of the issue under the block once Save was pressed; none before. */
  errorId: string | undefined;
  onChange: (condition: KeptCondition) => void;
  onRemove: () => void;
}) {
  const keyLabel = conditionKeyLabel(condition.field);
  const keyInvalid = errorId !== undefined && !condition.key;
  const valueInvalid = errorId !== undefined && condition.value === "";
  const fieldInvalid = errorId !== undefined && isRetiredConditionField(condition.field);
  return (
    <HStack gap={2} align="start" flexWrap="wrap" data-testid={`kept-condition-${position}`}>
      <ConditionSelect
        label={`Condition ${position} field`}
        value={condition.field}
        options={conditionFieldOptions(condition.field)}
        onChange={(field) => onChange(withConditionField({ condition, field }))}
        width="170px"
        describedBy={fieldInvalid ? errorId : undefined}
      />
      {keyLabel !== undefined && (
        <Input
          size="sm"
          width="140px"
          aria-label={`Condition ${position} ${keyLabel.toLowerCase()}`}
          aria-invalid={keyInvalid ? true : undefined}
          aria-describedby={keyInvalid ? errorId : undefined}
          placeholder={keyLabel}
          value={condition.key ?? ""}
          onChange={(event) => onChange({ ...condition, key: event.target.value })}
        />
      )}
      <ConditionSelect
        label={`Condition ${position} rule`}
        value={condition.rule}
        options={conditionRuleOptions({ field: condition.field, current: condition.rule })}
        onChange={(rule) => onChange({ ...condition, rule })}
        width="176px"
      />
      <Input
        size="sm"
        flex={1}
        minWidth="120px"
        aria-label={`Condition ${position} value`}
        aria-invalid={valueInvalid ? true : undefined}
        aria-describedby={valueInvalid ? errorId : undefined}
        placeholder="value"
        value={condition.value}
        onChange={(event) => onChange({ ...condition, value: event.target.value })}
      />
      <IconButton
        size="sm"
        variant="ghost"
        aria-label={`Remove condition ${position}`}
        onClick={onRemove}
      >
        <X size={14} />
      </IconButton>
    </HStack>
  );
}

/** What the member could take wrong about these conditions; nothing once they apply. */
const APPLY_NOTES: Readonly<Record<ConditionsApply, string | undefined>> = {
  applied: undefined,
  not_yet:
    "They are not applied yet: everything the query matches is judged. Saving this evaluation applies them.",
  batch: "A batch judges everything the query matches, so they do not apply at Batch level.",
};

export function OnlyWhenConditions({
  conditions,
  onChange,
  issue,
  apply,
}: {
  conditions: readonly KeptCondition[];
  onChange: (conditions: readonly KeptCondition[]) => void;
  /** What stops these conditions from saving, shown once Save was pressed. */
  issue: string | undefined;
  apply: ConditionsApply;
}) {
  const errorId = useId();
  const replace = (index: number, next: KeptCondition) =>
    onChange(conditions.map((condition, at) => (at === index ? next : condition)));
  const remove = (index: number) => onChange(conditions.filter((_, at) => at !== index));
  return (
    <Box as="section" aria-label="Only when" paddingX={3} paddingBottom={3} data-testid="only-when">
      <HStack gap={2} minHeight="28px" marginBottom={1}>
        <Text as="h3" textStyle="sm" fontWeight="semibold" flex={1}>
          Only when
        </Text>
        <Button size="xs" variant="ghost" onClick={() => onChange([])}>
          Remove all
        </Button>
      </HStack>
      {APPLY_NOTES[apply] && (
        <Text textStyle="xs" color="fg.muted" marginBottom={2} data-testid="only-when-note">
          {APPLY_NOTES[apply]}
        </Text>
      )}
      <VStack align="stretch" gap={2}>
        {conditions.map((condition, index) => (
          <ConditionRow
            // The list is only edited in place or shortened, so a row's place is its identity.
            key={index}
            condition={condition}
            position={index + 1}
            errorId={issue === undefined ? undefined : errorId}
            onChange={(next) => replace(index, next)}
            onRemove={() => remove(index)}
          />
        ))}
      </VStack>
      {issue && (
        <Text id={errorId} role="alert" textStyle="xs" color="fg.error" marginTop={2}>
          {issue}
        </Text>
      )}
    </Box>
  );
}

/** Said on an evaluator's page, whose save leaves the conditions as they are. */
const READ_ONLY_NOTES: typeof APPLY_NOTES = {
  ...APPLY_NOTES,
  not_yet:
    "They are not applied yet: everything the query matches is judged. Saving the online evaluation in its own editor applies them.",
};

/** The same conditions where only the query can change, with the way to the editor they are in. */
export function OnlyWhenSummary({
  conditions,
  apply,
  evaluationName,
  editHref,
}: {
  conditions: readonly KeptCondition[];
  apply: ConditionsApply;
  evaluationName: string;
  editHref: string;
}) {
  return (
    <Box as="section" aria-label="Only when" marginTop={2} data-testid="only-when-summary">
      <HStack gap={2} minHeight="28px">
        <Text as="h3" textStyle="sm" fontWeight="semibold" flex={1}>
          Only when
        </Text>
        <Button asChild size="xs" variant="ghost">
          <MonitorLink href={editHref} aria-label={`Edit the conditions of ${evaluationName}`}>
            Edit
          </MonitorLink>
        </Button>
      </HStack>
      <VStack as="ul" align="stretch" gap={1} listStyleType="none">
        {conditions.map((condition, index) => (
          <Text key={index} as="li" textStyle="sm" overflowWrap="anywhere">
            {conditionWordsOf(condition)}
          </Text>
        ))}
      </VStack>
      {READ_ONLY_NOTES[apply] && (
        <Text textStyle="xs" color="fg.muted" marginTop={1} data-testid="only-when-note">
          {READ_ONLY_NOTES[apply]}
        </Text>
      )}
    </Box>
  );
}
