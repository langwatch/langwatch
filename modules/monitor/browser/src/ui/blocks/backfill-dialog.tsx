/**
 * Backfill: the start date, what it would judge and cost, and the most it may spend. ADR-277.
 * @see modules/monitor/specs/online-evaluation-backfill-screens.feature
 */
import { Dialog } from "@langwatch/design-system/dialog";
import { InputGroup } from "@langwatch/design-system/input-group";
import {
  Box,
  Field,
  HStack,
  Input,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";
import type { OnlineEvaluationBackfillPreview } from "@langwatch/evaluation-contract";
import { nowEpochMs } from "@langwatch/time";
import { useState } from "react";

import { useDebouncedValue } from "../../behavior/use-debounced-value.ts";
import { useOnlineEvaluationBackfillPreview } from "../../behavior/use-online-evaluation-backfill.ts";
import {
  amountOf,
  costText,
  dayIn,
  defaultBackfillDay,
  isChangedSincePreview,
  previewNotesOf,
  startOfDay,
  suggestedAmountOf,
  toJudgeText,
} from "../../model/online-evaluation-backfill-words.ts";

/** What the member confirmed. */
export type BackfillStart = Readonly<{
  from: number;
  expected: number;
  revision: string;
  limitUsd: number | null;
}>;

export function BackfillDialog({
  projectId,
  monitorId,
  timeZone,
  isStarting,
  error,
  onClose,
  onStart,
}: {
  projectId: string;
  monitorId: string;
  timeZone: string;
  isStarting: boolean;
  /** Why the last start was refused. */
  error: unknown;
  onClose: () => void;
  onStart: (input: BackfillStart, options: { onRefused: (error: unknown) => void }) => void;
}) {
  const [openedAt] = useState(nowEpochMs);
  const [day, setDay] = useState(() => defaultBackfillDay({ nowMs: openedAt, timeZone }));
  /** Null until the member types an amount; the suggestion shows until then. */
  const [typedAmount, setTypedAmount] = useState<string | null>(null);
  const from = startOfDay({ day, timeZone });
  const settledFrom = useDebouncedValue({ value: from, delayMs: 500 });
  const read = useOnlineEvaluationBackfillPreview({ projectId, monitorId, from: settledFrom });
  const preview = settledFrom === from && !read.isFetching ? read.data : undefined;
  const amountText = typedAmount ?? suggestedAmountOf(preview);
  const amount = amountOf(amountText);
  const [isSubmitted, setSubmitted] = useState(false);
  const needsAmount = preview?.paysJudge === true && amount === null;
  const whyOff = whyNotStartable({ isDated: from !== undefined, isFailed: read.isError, preview });

  return (
    <Dialog
      open
      onClose={onClose}
      title="Backfill"
      description="Judge the traces you already have, from a date on. New traces are judged first, so this can take a while."
      busy={isStarting}
      onSubmit={(event) => {
        event.preventDefault();
        setSubmitted(true);
        if (from === undefined || !preview || whyOff || needsAmount) return;
        onStart(
          {
            from,
            expected: preview.toJudge.count,
            revision: preview.revision,
            limitUsd: preview.paysJudge ? amount : null,
          },
          {
            // Counted again at once, so what is confirmed next is the evaluation as it is now.
            onRefused: (refusal) => {
              if (isChangedSincePreview(refusal)) void read.refetch();
            },
          },
        );
      }}
      primaryAction={{
        type: "submit",
        label: "Start backfill",
        loading: isStarting,
        ...(whyOff ? { disabledReason: whyOff } : {}),
        "data-testid": "backfill-start",
      }}
      data-testid="backfill-dialog"
    >
      <VStack align="stretch" gap={4}>
        <Field.Root invalid={isSubmitted && from === undefined}>
          <Field.Label>From</Field.Label>
          <Input
            type="date"
            value={day}
            max={dayIn({ ms: openedAt, timeZone })}
            onChange={(event) => setDay(event.target.value)}
            data-testid="backfill-from"
          />
          <Field.ErrorText>Pick a start date</Field.ErrorText>
        </Field.Root>
        {settledFrom === from && read.isError ? (
          <HandledErrorAlert
            error={read.error}
            fallbackTitle="Couldn't count the traces from this date"
            onRetry={() => void read.refetch()}
          />
        ) : (
          <PreviewFigures preview={preview} />
        )}
        {preview?.paysJudge && preview.toJudge.count > 0 && (
          <Field.Root invalid={isSubmitted && needsAmount}>
            <Field.Label>Spend at most</Field.Label>
            <InputGroup startElement="$" width="full">
              <Input
                inputMode="decimal"
                value={amountText}
                onChange={(event) => setTypedAmount(event.target.value)}
                data-testid="backfill-amount"
              />
            </InputGroup>
            <Field.ErrorText>Enter an amount above $0</Field.ErrorText>
            <Field.HelperText>
              It stops here. This does not count toward the daily limit of the evaluation.
            </Field.HelperText>
          </Field.Root>
        )}
        {!!error && <HandledErrorAlert error={error} fallbackTitle="Couldn't start the backfill" />}
      </VStack>
    </Dialog>
  );
}

/** Why Start is off; undefined when it can be pressed. A missing field is said on the field. */
function whyNotStartable({
  isDated,
  isFailed,
  preview,
}: {
  isDated: boolean;
  isFailed: boolean;
  preview: OnlineEvaluationBackfillPreview | undefined;
}): string | undefined {
  if (!isDated) return undefined;
  if (preview)
    return preview.toJudge.count === 0 ? `No ${preview.unit} is left to judge` : undefined;
  return isFailed ? "The traces could not be counted" : "The traces are being counted";
}

/** How many and what they cost, with a line for each thing worth knowing first. */
function PreviewFigures({ preview }: { preview: OnlineEvaluationBackfillPreview | undefined }) {
  const isEmpty = preview?.toJudge.count === 0;
  return (
    <VStack align="stretch" gap={2} data-testid="backfill-preview">
      <HStack gap={8} align="start">
        <Figure label="To judge" value={preview && toJudgeText(preview)} testId="backfill-count" />
        <Figure label="Cost" value={preview && costText(preview)} testId="backfill-cost" />
      </HStack>
      {isEmpty && (
        <Text textStyle="sm" color="fg.muted" data-testid="backfill-empty">
          No {preview.unit} from this date is left to judge.
        </Text>
      )}
      {preview &&
        previewNotesOf(preview).map((note) => (
          <Text key={note} textStyle="sm" color="fg.muted">
            {note}
          </Text>
        ))}
    </VStack>
  );
}

function Figure({
  label,
  value,
  testId,
}: {
  label: string;
  /** Absent while it is counted. */
  value: string | undefined;
  testId: string;
}) {
  return (
    <Box data-testid={testId}>
      <Text textStyle="xs" color="fg.muted">
        {label}
      </Text>
      {value === undefined ? (
        <Skeleton height="20px" width="120px" marginTop={1} />
      ) : (
        <Text fontWeight="semibold" fontVariantNumeric="tabular-nums">
          {value}
        </Text>
      )}
    </Box>
  );
}
