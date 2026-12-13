/**
 * The editor's "When it runs and what happens" section: which version an existing evaluation
 * uses, and whether it judges every match or a sample. The daily cap sits on the cost strip.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { DeployLabelSelect } from "@langwatch/design-system/deploy-label-select";
import { InputGroup } from "@langwatch/design-system/input-group";
import { Circle, Field, HStack, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import { useState } from "react";

/** The labels the Uses version picker offers, with the version each points at. */
export type UsesVersion = Readonly<{
  value: string | undefined;
  onChange: (label: string | undefined) => void;
  labels: { label: string; version: number }[];
  latestVersion: number | null;
}>;

const RUN_MODES = [
  { value: "every", label: "Every match" },
  { value: "sample", label: "Sample" },
];

function SampleField({
  sample,
  onChange,
  error,
}: {
  sample: number;
  onChange: (sample: number) => void;
  error?: string | undefined;
}) {
  const [text, setText] = useState(
    Number.isNaN(sample) ? "" : String(Number((sample * 100).toFixed(2))),
  );
  return (
    <Field.Root invalid={!!error} width="auto">
      <HStack gap={2}>
        <InputGroup endElement="%" width="100px">
          <Input
            size="sm"
            inputMode="decimal"
            aria-label="Share of matches judged"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              const percent = Number(event.target.value);
              onChange(Number.isFinite(percent) ? percent / 100 : Number.NaN);
            }}
            data-testid="sample-percent"
          />
        </InputGroup>
        <Text textStyle="xs" color="fg.muted">
          of matching traces, picked the same way every time
        </Text>
      </HStack>
      {error && <Field.ErrorText>{error}</Field.ErrorText>}
    </Field.Root>
  );
}

export function WhenItRunsSection({
  sample,
  onSampleChange,
  sampleError,
  uses,
}: {
  sample: number;
  onSampleChange: (sample: number) => void;
  sampleError?: string | undefined;
  /** Present only for a saved evaluation, which has versions to pick from. */
  uses?: UsesVersion | undefined;
}) {
  const mode = sample < 1 || Number.isNaN(sample) ? "sample" : "every";
  return (
    <VStack align="stretch" gap={4} data-testid="when-it-runs">
      <HStack gap={2}>
        <Circle size="22px" bg="bg.muted" color="fg.muted" textStyle="xs" fontWeight="semibold">
          3
        </Circle>
        <Text as="h2" textStyle="md" fontWeight="semibold">
          When it runs and what happens
        </Text>
      </HStack>

      {uses && (
        <Field.Root>
          <Field.Label>Uses version</Field.Label>
          <HStack gap={3}>
            <DeployLabelSelect
              aria-label="Uses version"
              value={uses.value}
              onChange={uses.onChange}
              labels={uses.labels}
              latestVersion={uses.latestVersion}
              data-testid="uses-version"
            />
            <Text textStyle="xs" color="fg.muted">
              {uses.value
                ? `Follows ${uses.value} from the next trace; a removed label runs the latest version.`
                : "Runs the latest version, every save."}
            </Text>
          </HStack>
        </Field.Root>
      )}

      <Field.Root>
        <Field.Label>Runs on</Field.Label>
        <HStack gap={3} flexWrap="wrap">
          <SegmentedControl
            size="sm"
            aria-label="Runs on"
            items={RUN_MODES}
            value={mode}
            onValueChange={({ value }) => onSampleChange(value === "sample" ? 0.5 : 1)}
          />
          {mode === "sample" && (
            <SampleField sample={sample} onChange={onSampleChange} error={sampleError} />
          )}
        </HStack>
      </Field.Root>
    </VStack>
  );
}
