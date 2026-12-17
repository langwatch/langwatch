/**
 * The editor's "When it runs and what happens" section: which version an existing evaluation
 * uses, whether it judges every match or a sample, and the follow-up actions still to come. The
 * daily cap sits on the cost strip.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { Checkbox } from "@langwatch/design-system/checkbox";
import { DeployLabelSelect } from "@langwatch/design-system/deploy-label-select";
import { InputGroup } from "@langwatch/design-system/input-group";
import {
  Badge,
  Box,
  Field,
  HStack,
  Input,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import { SimpleSlider } from "@langwatch/design-system/slider";
import { useState } from "react";

import { EditorRow, RowField } from "../elements/editor-row.tsx";
import { EditorSection } from "../elements/editor-section.tsx";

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

/** What a result can set off once the editor writes it; none is offered yet. */
const FOLLOW_UPS = ["Send alert", "Add to dataset", "Add a label", "Ask Langy to investigate"];

function percentText(sample: number): string {
  return Number.isNaN(sample) ? "" : String(Number((sample * 100).toFixed(2)));
}

/** The share of matches judged: a slider for the rough pick, the number for the exact one. */
function SampleControl({
  sample,
  isSample,
  onChange,
  error,
}: {
  sample: number;
  isSample: boolean;
  onChange: (sample: number) => void;
  error?: string | undefined;
}) {
  const [text, setText] = useState(percentText(sample));
  const percent = Number.isNaN(sample) ? 0 : Math.min(100, Math.max(0, sample * 100));
  return (
    <Field.Root invalid={!!error} width="auto">
      <HStack gap={3}>
        <Box width="150px" opacity={isSample ? 1 : 0.4}>
          <SimpleSlider
            size="sm"
            colorPalette="orange"
            min={1}
            max={100}
            step={1}
            value={[percent]}
            disabled={!isSample}
            aria-label={["Share of matches judged, slider"]}
            onValueChange={({ value }) => {
              const next = value[0] ?? 100;
              setText(String(next));
              onChange(next / 100);
            }}
          />
        </Box>
        {isSample ? (
          <InputGroup endElement="%" width="76px">
            <Input
              size="xs"
              inputMode="decimal"
              fontWeight="semibold"
              aria-label="Share of matches judged"
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                const typed = Number(event.target.value);
                onChange(Number.isFinite(typed) ? typed / 100 : Number.NaN);
              }}
              data-testid="sample-percent"
            />
          </InputGroup>
        ) : (
          <Text textStyle="sm" fontWeight="semibold" fontVariantNumeric="tabular-nums">
            100%
          </Text>
        )}
      </HStack>
      {error && <Field.ErrorText>{error}</Field.ErrorText>}
    </Field.Root>
  );
}

function FollowUpActions() {
  return (
    <EditorRow label="Follow-up actions" testId="follow-up-actions">
      {FOLLOW_UPS.map((action) => (
        <HStack
          key={action}
          gap={2}
          height="30px"
          paddingLeft={2}
          paddingRight={2.5}
          borderWidth="1px"
          borderColor="border"
          borderRadius="md"
          bg="bg.panel"
          opacity={0.6}
        >
          <Checkbox size="sm" disabled aria-label={`${action}, coming soon`}>
            <Text as="span" textStyle="xs" color="fg.muted">
              {action}
            </Text>
          </Checkbox>
          <Badge size="xs" variant="subtle" colorPalette="gray">
            Soon
          </Badge>
        </HStack>
      ))}
    </EditorRow>
  );
}

export function WhenItRunsSection({
  sample,
  onSampleChange,
  sampleError,
  uses,
  isActive,
  onActivate,
}: {
  sample: number;
  onSampleChange: (sample: number) => void;
  sampleError?: string | undefined;
  /** Present only for a saved evaluation, which has versions to pick from. */
  uses?: UsesVersion | undefined;
  isActive: boolean;
  onActivate: () => void;
}) {
  const mode = sample < 1 || Number.isNaN(sample) ? "sample" : "every";
  return (
    <EditorSection
      number={3}
      title="When it runs and what happens"
      isActive={isActive}
      onActivate={onActivate}
      testId="when-it-runs"
    >
      <VStack align="stretch" gap={2}>
        {uses && (
          <RowField label="Uses version">
            <HStack gap={3} flexWrap="wrap">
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
          </RowField>
        )}

        <EditorRow label="Runs on">
          <SegmentedControl
            size="xs"
            aria-label="Runs on"
            items={RUN_MODES}
            value={mode}
            onValueChange={({ value }) => onSampleChange(value === "sample" ? 0.5 : 1)}
          />
          <SampleControl
            key={mode}
            sample={sample}
            isSample={mode === "sample"}
            onChange={onSampleChange}
            error={sampleError}
          />
        </EditorRow>

        <FollowUpActions />
      </VStack>
    </EditorSection>
  );
}
