/**
 * How to judge for Exact checks: which check it is, then what Exact match overlooks or the rules
 * Text rules holds. Query result keeps its own form (query-judge-body.tsx).
 * @see modules/monitor/specs/online-evaluation-editor-exact-checks.feature
 */
import {
  Alert,
  Box,
  Button,
  HStack,
  IconButton,
  Input,
  NativeSelect,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import { Switch } from "@langwatch/design-system/switch";
import { Tooltip } from "@langwatch/design-system/tooltip";
import {
  EXACT_CHECK_CHOICES,
  EXACT_MATCH_CHOICES,
  type ExactCheckKind,
  type ExactChecks,
  NEW_TEXT_RULE,
  QUERY_RESULT_NEEDS_MICROBATCH,
  TEXT_RULE_FIELDS,
  TEXT_RULE_KINDS,
  type TextRule,
} from "@langwatch/monitor-contract/draft";
import { Plus, X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { EditorRow } from "../elements/editor-row.tsx";
import { FieldGroup } from "../elements/field-group.tsx";
import { QueryFixButton } from "../elements/query-fix-button.tsx";

type CheckEngine = (typeof EXACT_CHECK_CHOICES)[number]["engine"];

/** Query result's name where it cannot run: hovering or focusing it says why. */
function QueryResultOff({ label }: { label: string }) {
  return (
    <Tooltip content={QUERY_RESULT_NEEDS_MICROBATCH} showArrow positioning={{ placement: "top" }}>
      <Box
        as="span"
        tabIndex={0}
        role="note"
        aria-label={`${label}. ${QUERY_RESULT_NEEDS_MICROBATCH}`}
        data-testid="query-result-off"
      >
        {label}
      </Box>
    </Tooltip>
  );
}

/** The choice between the checks inside Exact checks. */
export function ExactCheckPicker({
  value,
  onChange,
  offersQueryResult,
  isMicrobatchEnabled,
}: {
  value: CheckEngine;
  onChange: (engine: CheckEngine) => void;
  /** False on an evaluator's own page, where there is no query to read a result from. */
  offersQueryResult: boolean;
  isMicrobatchEnabled: boolean;
}) {
  const choices = EXACT_CHECK_CHOICES.filter(
    ({ engine }) => offersQueryResult || engine !== "query",
  );
  return (
    <EditorRow label="Check">
      <SegmentedControl
        size="xs"
        aria-label="Check"
        data-testid="exact-check-picker"
        items={choices.map(({ engine, label }) => {
          const isOff = engine === "query" && !isMicrobatchEnabled;
          return {
            value: engine,
            label: isOff ? <QueryResultOff label={label} /> : label,
            disabled: isOff,
          };
        })}
        value={value}
        onValueChange={({ value: picked }) => onChange((picked ?? value) as CheckEngine)}
      />
    </EditorRow>
  );
}

function RuleSelect<Value extends string>({
  label,
  width,
  value,
  choices,
  onChange,
}: {
  label: string;
  width: string;
  value: Value;
  choices: readonly Readonly<{ value: Value; label: string }>[];
  onChange: (value: Value) => void;
}) {
  return (
    <NativeSelect.Root size="sm" width={width} flexShrink={0}>
      <NativeSelect.Field
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value as Value)}
      >
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </NativeSelect.Field>
      <NativeSelect.Indicator />
    </NativeSelect.Root>
  );
}

function TextRules({
  rules,
  onChange,
  error,
}: {
  rules: readonly TextRule[];
  onChange: (rules: readonly TextRule[]) => void;
  error?: string | undefined;
}) {
  const change = (at: number, next: Partial<TextRule>) =>
    onChange(rules.map((rule, index) => (index === at ? { ...rule, ...next } : rule)));
  return (
    <FieldGroup label="Pass when" error={error}>
      <VStack align="stretch" gap={2}>
        {rules.map((rule, index) => (
          <HStack key={index} gap={2} flexWrap="wrap" data-testid={`text-rule-${index}`}>
            <RuleSelect
              label={`Rule ${index + 1} reads`}
              width="96px"
              value={rule.field}
              choices={TEXT_RULE_FIELDS}
              onChange={(field) => change(index, { field })}
            />
            <RuleSelect
              label={`Rule ${index + 1} check`}
              width="176px"
              value={rule.rule}
              choices={TEXT_RULE_KINDS}
              onChange={(kind) => change(index, { rule: kind })}
            />
            <HStack flex="1 1 160px" gap={1}>
              <Input
                size="sm"
                aria-label={`Rule ${index + 1} text`}
                value={rule.value}
                onChange={(event) => change(index, { value: event.target.value })}
              />
              <IconButton
                size="xs"
                variant="ghost"
                aria-label={`Remove rule ${index + 1}`}
                onClick={() => onChange(rules.filter((_, at) => at !== index))}
              >
                <X size={14} />
              </IconButton>
            </HStack>
          </HStack>
        ))}
        <Button
          size="xs"
          variant="outline"
          alignSelf="flex-start"
          onClick={() => onChange([...rules, NEW_TEXT_RULE])}
          data-testid="add-text-rule"
        >
          <Plus size={13} /> Add rule
        </Button>
      </VStack>
    </FieldGroup>
  );
}

function ExactMatchSwitches({
  label,
  match,
  onChange,
  error,
}: {
  label: string;
  match: ExactChecks["match"];
  onChange: (match: ExactChecks["match"]) => void;
  error?: string | undefined;
}) {
  return (
    <FieldGroup label={label} error={error}>
      <VStack align="start" gap={2} paddingTop={1}>
        {EXACT_MATCH_CHOICES.map(({ key, label }) => (
          <Switch
            key={key}
            size="sm"
            colorPalette="orange"
            checked={match[key]}
            onCheckedChange={({ checked }) => onChange({ ...match, [key]: checked })}
          >
            <Text as="span" textStyle="sm">
              {label}
            </Text>
          </Switch>
        ))}
      </VStack>
    </FieldGroup>
  );
}

export function ExactChecksBody({
  check,
  checks,
  onChange,
  error,
  missing,
  fix,
  compared,
  onShowCode,
}: {
  check: ExactCheckKind;
  checks: ExactChecks;
  onChange: (checks: ExactChecks) => void;
  error?: string | undefined;
  /** What the check reads and the query does not select, said before anyone tries to save. */
  missing?: string | undefined;
  /** What selects it, where one press can. */
  fix?: ComponentProps<typeof QueryFixButton>["fix"];
  /** The two fields Exact match compares; absent where no query is edited. */
  compared?: ReactNode;
  /** Absent while the code is already open. */
  onShowCode?: (() => void) | undefined;
}) {
  return (
    <VStack align="stretch" gap={3} data-testid="exact-checks-body">
      {check === "exact_match" && compared}
      {check === "exact_match" ? (
        <ExactMatchSwitches
          label={compared ? "Allow" : "Compare"}
          match={checks.match}
          onChange={(match) => onChange({ ...checks, match })}
          error={error}
        />
      ) : (
        <TextRules
          rules={checks.rules}
          onChange={(rules) => onChange({ ...checks, rules })}
          error={error}
        />
      )}
      {missing && (!error || fix) && (
        <Alert.Root status="info" size="sm" alignItems="center" data-testid="exact-check-missing">
          <Alert.Indicator />
          <Alert.Title flex={1}>{missing}</Alert.Title>
          <QueryFixButton fix={fix} />
        </Alert.Root>
      )}
      {onShowCode && (
        <EditorRow label="">
          <Button size="xs" variant="outline" onClick={onShowCode} data-testid="show-code">
            Show code
          </Button>
        </EditorRow>
      )}
    </VStack>
  );
}
