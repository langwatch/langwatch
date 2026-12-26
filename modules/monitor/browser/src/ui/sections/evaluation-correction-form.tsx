/**
 * The form a person corrects one evaluation result with: what it should have been, why, and
 * whether the judge learns from it. Lent to the trace drawer; the Review tab draws it too.
 * Spec: modules/trace/specs/trace-evaluation-correction.feature
 */
import type { AnnotationCorrection } from "@langwatch/annotation-contract";
import { Checkbox } from "@langwatch/design-system/checkbox";
import {
  Button,
  HStack,
  Input,
  NativeSelect,
  Skeleton,
  Text,
  Textarea,
  VStack,
} from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import { HandledErrorAlert } from "@langwatch/error-views";
import { REVIEW_NOTE_MAX, type ReviewResult } from "@langwatch/evaluation-contract";
import type { EvaluationCorrectionFormProps } from "@langwatch/monitor-client";
import { type ReactNode, useState } from "react";

import {
  type CorrectionToSave,
  useEvaluationCorrection,
} from "../../behavior/use-evaluation-correction.ts";
import {
  canSaveCorrection,
  firstCorrectionOf,
  otherLabelsOf,
} from "../../model/evaluation-correction.ts";

export function EvaluationCorrectionForm({
  projectId,
  evaluationId,
  canTeach,
  onClose,
  onCorrected,
  onSaved,
}: EvaluationCorrectionFormProps) {
  const form = useEvaluationCorrection({ projectId, evaluationId, onCorrected, onSaved });
  const { data } = form.result;
  // A failed refetch keeps the form and what was typed: the alert sits above them.
  const failure = form.result.error ? (
    <HandledErrorAlert
      error={form.result.error}
      fallbackTitle="Couldn't read this result"
      onRetry={() => void form.result.refetch()}
    />
  ) : null;
  if (!data) {
    if (!failure) return <Skeleton height="96px" data-testid="correction-loading" />;
    return <WithCancel onClose={onClose}>{failure}</WithCancel>;
  }
  if (data.kind === null) {
    return (
      <WithCancel onClose={onClose}>
        <Text textStyle="xs" color="fg.muted">
          This result has no answer to correct.
        </Text>
      </WithCancel>
    );
  }
  return (
    <VStack align="stretch" gap={3} data-testid="correction-form">
      {failure}
      <CorrectionFields
        result={data}
        canTeach={canTeach}
        isSaving={form.isSaving}
        onClose={onClose}
        onSave={form.save}
      />
      {form.correctError && (
        <HandledErrorAlert error={form.correctError} fallbackTitle="Couldn't save the correction" />
      )}
      {form.addError && (
        <VStack align="stretch" gap={1}>
          <Text textStyle="xs">Your correction is saved, but the judge did not get it.</Text>
          <HandledErrorAlert error={form.addError} fallbackTitle="Couldn't add the example" />
        </VStack>
      )}
      {form.removeError && (
        <VStack align="stretch" gap={1}>
          <Text textStyle="xs">Your correction is saved, but the judge still has the example.</Text>
          <HandledErrorAlert error={form.removeError} fallbackTitle="Couldn't remove the example" />
        </VStack>
      )}
    </VStack>
  );
}

/** What stands in for the form, with the way out the form has. */
function WithCancel({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return (
    <VStack align="start" gap={2}>
      {children}
      <Button size="xs" variant="ghost" onClick={onClose}>
        Cancel
      </Button>
    </VStack>
  );
}

function CorrectionFields({
  result,
  canTeach,
  isSaving,
  onClose,
  onSave,
}: {
  result: ReviewResult;
  canTeach: boolean;
  isSaving: boolean;
  onClose: () => void;
  onSave: (input: CorrectionToSave) => void;
}) {
  const [correction, setCorrection] = useState(() => firstCorrectionOf(result));
  const [note, setNote] = useState(result.correction?.note ?? "");
  const isExample = result.correction?.isExample ?? false;
  const [wantsExample, setWantsExample] = useState(result.correction === null || isExample);
  const teach = wantsExample && canTeach && result.example.kind === "available";
  const withoutIt = isExample && canTeach ? "remove" : "leave";
  return (
    <>
      <HStack gap={3} flexWrap="wrap">
        <Text textStyle="xs" fontWeight="medium">
          Should be
        </Text>
        <AnswerField result={result} correction={correction} onChange={setCorrection} />
      </HStack>
      <Textarea
        size="sm"
        rows={2}
        autoresize
        maxLength={REVIEW_NOTE_MAX}
        aria-label="Why"
        placeholder={teach ? "Why? The judge learns from this." : "Why?"}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      {canTeach && (
        <ExampleChoice example={result.example} checked={wantsExample} onChange={setWantsExample} />
      )}
      <HStack gap={2}>
        <Button
          size="xs"
          colorPalette="orange"
          loading={isSaving}
          disabled={!canSaveCorrection({ result, correction })}
          onClick={() => {
            if (correction) onSave({ correction, note, example: teach ? "add" : withoutIt });
          }}
        >
          Save correction
        </Button>
        <Button size="xs" variant="ghost" disabled={isSaving} onClick={onClose}>
          Cancel
        </Button>
      </HStack>
    </>
  );
}

/** Whether the judge gets the correction as an example; nothing where its evaluator is no judge. */
function ExampleChoice({
  example,
  checked,
  onChange,
}: {
  example: ReviewResult["example"];
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  if (example.kind === "unavailable") return null;
  if (example.kind === "full") {
    return (
      <Text textStyle="xs" color="fg.muted" data-testid="correction-examples-full">
        This judge holds all {example.max} examples it can. Remove one in the Review tab of its
        online evaluation to add this one.
      </Text>
    );
  }
  return (
    <VStack align="stretch" gap={1}>
      <Checkbox
        size="sm"
        checked={checked}
        onCheckedChange={(change) => onChange(change.checked === true)}
      >
        Use as an example for this judge
      </Checkbox>
      <Text textStyle="2xs" color="fg.muted">
        Copies the judged text into the evaluator, where everyone who can open it can read it.
      </Text>
    </VStack>
  );
}

type AnswerFieldProps = {
  result: ReviewResult;
  correction: AnnotationCorrection | null;
  onChange: (correction: AnnotationCorrection | null) => void;
};

/** What the result should have been, picked the way its judge answers. */
function AnswerField({ result, correction, onChange }: AnswerFieldProps) {
  if (result.kind === "pass_fail") {
    return (
      <SegmentedControl
        size="xs"
        aria-label="Should be"
        value={correction?.passed ? "pass" : "fail"}
        items={[
          { value: "pass", label: "Pass" },
          { value: "fail", label: "Fail" },
        ]}
        onValueChange={({ value }) => onChange({ passed: value === "pass" })}
      />
    );
  }
  if (result.kind === "score") {
    return <ScoreField range={result.range} correction={correction} onChange={onChange} />;
  }
  if (result.labels.length === 0) {
    return (
      <Input
        size="xs"
        width="200px"
        aria-label="Should be"
        value={correction?.label ?? ""}
        onChange={(event) => onChange(event.target.value ? { label: event.target.value } : null)}
      />
    );
  }
  return (
    <NativeSelect.Root size="xs" width="200px">
      <NativeSelect.Field
        aria-label="Should be"
        value={correction?.label ?? ""}
        onChange={(event) => onChange(event.target.value ? { label: event.target.value } : null)}
      >
        <option value="" disabled>
          Pick a label
        </option>
        {otherLabelsOf(result).map((label) => (
          <option key={label} value={label}>
            {label}
          </option>
        ))}
      </NativeSelect.Field>
      <NativeSelect.Indicator />
    </NativeSelect.Root>
  );
}

function ScoreField({
  range,
  correction,
  onChange,
}: Omit<AnswerFieldProps, "result"> & Pick<ReviewResult, "range">) {
  const [text, setText] = useState(correction?.score === undefined ? "" : String(correction.score));
  return (
    <>
      <Input
        size="xs"
        type="number"
        step="any"
        width="100px"
        aria-label="Should be"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          const score = Number(event.target.value);
          const isScore = event.target.value.trim() !== "" && Number.isFinite(score);
          onChange(isScore ? { score } : null);
        }}
      />
      {range && (
        <Text textStyle="xs" color="fg.muted">
          {range.min} to {range.max}
        </Text>
      )}
    </>
  );
}
