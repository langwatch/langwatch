/**
 * The pieces of the follow-up actions block: an action chip with its tick and grey summary, the
 * settings line under a ticked action, and the When and Grouped pickers. Props only, no reads.
 */
import { VALUE_ALERT_DEFAULT_MIN_RESULTS } from "@langwatch/automation-contract";
import { Checkbox } from "@langwatch/design-system/checkbox";
import { DisabledReason, type DisabledReasonFix } from "@langwatch/design-system/disabled-reason";
import {
  Box,
  Button,
  HStack,
  Input,
  NativeSelect,
  Text,
} from "@langwatch/design-system/primitives";
import { useState, type ReactNode } from "react";

import {
  BATCH_METRIC_DEFAULTS,
  DEFAULT_FOLLOW_UP_CADENCE,
  DEFAULT_RATE_THRESHOLD_PERCENT,
  DEFAULT_RATE_WINDOW_MINUTES,
  RATE_WINDOWS_MINUTES,
  type FollowUpWhen,
} from "../../model/follow-up-statement.ts";
import { windowWords } from "../../model/trigger-condition-words.ts";

function parseTyped(text: string): number | undefined {
  const typed = Number(text);
  return text.trim() !== "" && Number.isFinite(typed) ? typed : undefined;
}

/**
 * A number typed as text: the text stays as typed ("99." on the way to "99.5"), each value that
 * parses is normalised and written, and on blur the field shows the value that was written.
 */
export function NumberDraftInput({
  label,
  value,
  width,
  normalise = (typed) => typed,
  onChange,
}: {
  label: string;
  value: number;
  width: string;
  normalise?: (typed: number) => number;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const [written, setWritten] = useState(value);
  if (value !== written) {
    setWritten(value);
    setText(String(value));
  }
  return (
    <Input
      size="xs"
      width={width}
      inputMode="decimal"
      aria-label={label}
      aria-invalid={parseTyped(text) === undefined ? true : undefined}
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        const typed = parseTyped(event.target.value);
        if (typed === undefined) return;
        const next = normalise(typed);
        setWritten(next);
        onChange(next);
      }}
      onBlur={() => setText(String(written))}
    />
  );
}

function chipBorderOf({ checked, issueId }: { checked: boolean; issueId?: string | undefined }) {
  if (issueId) return "border.error";
  return checked ? "border.emphasized" : "border";
}

/** One action: its tick, its name, and when folded what it does in grey. */
export function FollowUpActionChip({
  label,
  checked,
  summary,
  issueId,
  disabled = false,
  offReason,
  offFix,
  onCheckedChange,
  onOpen,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  /** Why the action cannot be ticked here, said on hover; absent where it can. */
  offReason?: string | undefined;
  /** What makes it tickable, offered only to a member who may tick it. */
  offFix?: DisabledReasonFix | undefined;
  summary?: string | undefined;
  /** The id of the line saying what this ticked action misses, while it is shown. */
  issueId?: string | undefined;
  onCheckedChange: (checked: boolean) => void;
  onOpen?: (() => void) | undefined;
}) {
  const chip = (
    <HStack
      gap={2}
      minHeight="30px"
      maxWidth="full"
      paddingLeft={2}
      paddingRight={2.5}
      paddingY={1}
      borderWidth="1px"
      borderColor={chipBorderOf({ checked, issueId })}
      borderRadius="md"
      bg="bg.panel"
      data-testid={`follow-up-${label}`}
    >
      <Checkbox
        size="sm"
        checked={checked}
        disabled={disabled || offReason !== undefined}
        aria-label={label}
        invalid={!!issueId}
        inputProps={{ "aria-describedby": issueId }}
        onCheckedChange={({ checked: next }) => onCheckedChange(next === true)}
      >
        <Text as="span" textStyle="xs" color={checked ? "fg" : "fg.muted"} whiteSpace="nowrap">
          {label}
        </Text>
      </Checkbox>
      {summary && onOpen && (
        <Button
          variant="plain"
          size="2xs"
          paddingX={0}
          height="auto"
          minWidth={0}
          flexShrink={1}
          whiteSpace="normal"
          textAlign="left"
          color="fg.subtle"
          fontWeight="normal"
          aria-label={`Change ${label}`}
          onClick={onOpen}
        >
          {summary}
        </Button>
      )}
      {summary && !onOpen && (
        <Text as="span" textStyle="xs" color="fg.subtle">
          {summary}
        </Text>
      )}
    </HStack>
  );
  if (offReason === undefined) return chip;
  return (
    <DisabledReason label={label} reason={offReason} fix={disabled ? undefined : offFix}>
      {chip}
    </DisabledReason>
  );
}

/** What a ticked action misses before the evaluation can save, named after the action. */
export function FollowUpIssueLine({
  id,
  label,
  message,
}: {
  id: string;
  label: string;
  message: string;
}) {
  return (
    <Text id={id} role="alert" flexBasis="100%" textStyle="xs" color="fg.error" data-testid={id}>
      {label}: {message}
    </Text>
  );
}

/** The settings of a ticked action: a full-width line under the chips. */
export function FollowUpSettings({
  label,
  children,
  onDone,
}: {
  label: string;
  children: ReactNode;
  onDone: () => void;
}) {
  return (
    <HStack
      as="fieldset"
      minWidth={0}
      margin={0}
      flexBasis="100%"
      flexWrap="wrap"
      gap={3}
      paddingX={2.5}
      paddingY={1.5}
      borderWidth="1px"
      borderColor="border"
      borderRadius="md"
      bg="bg.subtle"
      aria-label={`${label} settings`}
    >
      {children}
      <Box flex={1} />
      <Button variant="plain" size="2xs" color="fg.info" onClick={onDone}>
        Done
      </Button>
    </HStack>
  );
}

/** A label and a small picker, as the mock's "When [every fail ▾]". */
export function InlinePicker({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <HStack gap={1.5}>
      <Text as="span" textStyle="xs" color="fg.muted">
        {label}
      </Text>
      <NativeSelect.Root size="xs" width="auto">
        <NativeSelect.Field
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
    </HStack>
  );
}

const CADENCES = [
  { value: "immediate", label: "not grouped" },
  { value: "5min_digest", label: "every 5 minutes" },
  { value: "15min_digest", label: "every 15 minutes" },
  { value: "hourly_digest", label: "every hour" },
] as const;

const BATCH_METRICS = [
  { value: "pass_rate", label: "the pass rate is under" },
  { value: "average_score", label: "the average score is under" },
  { value: "judged", label: "fewer are judged than" },
  { value: "stopped", label: "the batch stops early" },
] as const;

type BatchWhen = Extract<FollowUpWhen, { kind: "batch" }>;

/** A batch metric as picked; the average score starts inside the judge's own range. */
function batchWhenOf({ metric, scoreLine }: { metric: BatchWhen["metric"]; scoreLine: number }) {
  return metric === "average_score"
    ? { kind: "batch" as const, metric, threshold: scoreLine, isStartingLine: true }
    : { kind: "batch" as const, metric, threshold: BATCH_METRIC_DEFAULTS[metric] };
}

/** When a batch alert fires: its metric, and the line for all but an early stop. */
function BatchWhenFields({
  when,
  scoreLine,
  onChange,
}: {
  when: BatchWhen;
  scoreLine: number;
  onChange: (when: FollowUpWhen) => void;
}) {
  const isRate = when.metric === "pass_rate";
  return (
    <>
      <InlinePicker
        label="When a batch settles and"
        value={when.metric}
        options={BATCH_METRICS}
        onChange={(picked) => {
          const metric = BATCH_METRICS.find((option) => option.value === picked)?.value;
          if (metric) onChange(batchWhenOf({ metric, scoreLine }));
        }}
      />
      {when.metric !== "stopped" && (
        <HStack gap={1.5}>
          <NumberDraftInput
            label={isRate ? "Pass rate line, percent" : "Batch line"}
            width="64px"
            value={when.threshold}
            normalise={(typed) => (isRate ? Math.min(100, Math.max(0, typed)) : typed)}
            onChange={(threshold) => onChange({ kind: "batch", metric: when.metric, threshold })}
          />
          {isRate && (
            <Text as="span" textStyle="xs" color="fg.muted">
              %
            </Text>
          )}
        </HStack>
      )}
    </>
  );
}

type WindowedWhen = Extract<FollowUpWhen, { kind: "rate" | "score" }>;

/** The kinds a trace-level alert fires on, and what each starts at when picked. */
const WHEN_KINDS = [
  { value: "every_fail", label: "every fail" },
  { value: "rate", label: "the pass rate drops" },
  { value: "score", label: "the average score drops" },
] as const;

function whenOfKind({ kind, scoreLine }: { kind: string; scoreLine: number }): FollowUpWhen {
  if (kind === "rate") {
    return {
      kind: "rate",
      thresholdPercent: DEFAULT_RATE_THRESHOLD_PERCENT,
      windowMinutes: DEFAULT_RATE_WINDOW_MINUTES,
    };
  }
  if (kind === "score") {
    return {
      kind: "score",
      threshold: scoreLine,
      windowMinutes: DEFAULT_RATE_WINDOW_MINUTES,
      isStartingLine: true,
    };
  }
  return { kind: "every_fail", cadence: DEFAULT_FOLLOW_UP_CADENCE };
}

/** The line under which a windowed alert fires, as a percent for the pass rate. */
function LineField({
  when,
  onChange,
}: {
  when: WindowedWhen;
  onChange: (when: FollowUpWhen) => void;
}) {
  if (when.kind === "score") {
    return (
      <NumberDraftInput
        label="Average score line"
        width="56px"
        value={when.threshold}
        onChange={(threshold) =>
          onChange({ kind: "score", threshold, windowMinutes: when.windowMinutes })
        }
      />
    );
  }
  return (
    <>
      <NumberDraftInput
        label="Pass rate line, percent"
        width="56px"
        value={when.thresholdPercent}
        normalise={(typed) => Math.min(100, Math.max(0, typed))}
        onChange={(thresholdPercent) => onChange({ ...when, thresholdPercent })}
      />
      <Text as="span" textStyle="xs" color="fg.muted">
        %
      </Text>
    </>
  );
}

/** A windowed alert's line and the window it reads. */
function WindowedWhenFields({
  when,
  onChange,
}: {
  when: WindowedWhen;
  onChange: (when: FollowUpWhen) => void;
}) {
  return (
    <HStack gap={1.5}>
      <Text as="span" textStyle="xs" color="fg.muted">
        under
      </Text>
      <LineField when={when} onChange={onChange} />
      <InlinePicker
        label="over"
        value={String(when.windowMinutes)}
        options={RATE_WINDOWS_MINUTES.map((minutes) => ({
          value: String(minutes),
          label: windowWords(minutes),
        }))}
        onChange={(minutes) => onChange({ ...when, windowMinutes: Number(minutes) })}
      />
      <Text as="span" textStyle="xs" color="fg.muted">
        with at least {VALUE_ALERT_DEFAULT_MIN_RESULTS} results
      </Text>
    </HStack>
  );
}

/** The score a fail is under, for an evaluation that answers with a score and no pass or fail. */
export function FailLineField({
  line,
  onChange,
}: {
  line: number;
  /** Left out for a member who cannot edit, who reads the line as text. */
  onChange?: ((line: number) => void) | undefined;
}) {
  if (!onChange) {
    return (
      <Text flexBasis="100%" textStyle="xs" color="fg.muted" data-testid="follow-up-fail-line">
        Counts as a fail below {line}
      </Text>
    );
  }
  return (
    <HStack flexBasis="100%" gap={1.5} data-testid="follow-up-fail-line">
      <Text as="span" textStyle="xs" color="fg.muted">
        Counts as a fail below
      </Text>
      <NumberDraftInput
        label="Counts as a fail below"
        width="56px"
        value={line}
        onChange={onChange}
      />
    </HStack>
  );
}

/** When the alert fires, and for every fail how its messages are grouped. */
export function FollowUpWhenFields({
  when,
  scoreLine,
  onChange,
}: {
  when: FollowUpWhen;
  /** Where an average score alert starts, inside the scores this evaluation answers with. */
  scoreLine: number;
  onChange: (when: FollowUpWhen) => void;
}) {
  if (when.kind === "batch") {
    return <BatchWhenFields when={when} scoreLine={scoreLine} onChange={onChange} />;
  }
  return (
    <>
      <InlinePicker
        label="When"
        value={when.kind}
        options={WHEN_KINDS}
        onChange={(kind) => onChange(whenOfKind({ kind, scoreLine }))}
      />
      {when.kind === "every_fail" ? (
        <InlinePicker
          label="Grouped"
          value={when.cadence}
          options={CADENCES}
          onChange={(cadence) =>
            onChange({ kind: "every_fail", cadence: cadence as typeof when.cadence })
          }
        />
      ) : (
        <WindowedWhenFields when={when} onChange={onChange} />
      )}
    </>
  );
}
