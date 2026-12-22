/**
 * The editor's "When it runs and what happens" section: which version an existing evaluation
 * uses, whether it judges every match or a sample, the follow-up actions a peer lends and the
 * daily cap.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { Checkbox } from "@langwatch/design-system/checkbox";
import { DeployLabelSelect } from "@langwatch/design-system/deploy-label-select";
import { InputGroup } from "@langwatch/design-system/input-group";
import { Box, Field, HStack, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import { SimpleSlider } from "@langwatch/design-system/slider";
import { useState, type ReactNode } from "react";

import { DailyCap, type DailyCapField } from "../blocks/daily-cap.tsx";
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

/** What a result can set off, drawn disabled while no module lends the row. */
const FOLLOW_UPS = ["Send alert", "Add to dataset", "Add a label"];

/** At batch level only the alert applies. */
const BATCH_FOLLOW_UPS = ["Send alert"];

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

function FollowUpActions({ isBatch }: { isBatch: boolean }) {
  return (
    <EditorRow
      label="Follow-up actions"
      testId="follow-up-actions"
      helper="Follow-up actions cannot be set up here yet."
    >
      {(isBatch ? BATCH_FOLLOW_UPS : FOLLOW_UPS).map((action) => (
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
          <Checkbox size="sm" disabled aria-label={action}>
            <Text as="span" textStyle="xs" color="fg.muted">
              {action}
            </Text>
          </Checkbox>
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
  followUps,
  batchItems,
  batchLimitNote,
  batchOverlapNote,
  dailyCap,
}: {
  sample: number;
  onSampleChange: (sample: number) => void;
  sampleError?: string | undefined;
  /** Present only for a saved evaluation, which has versions to pick from. */
  uses?: UsesVersion | undefined;
  /** The follow-up actions row a peer lends; absent, the row says it cannot be set up yet. */
  followUps?: ReactNode;
  /** At batch level, what a batch judges ("traces"): every match, never a sample. */
  batchItems?: string | undefined;
  /** At batch level, said when a window matches more than one batch judges. */
  batchLimitNote?: string | undefined;
  /** At batch level, said when windows overlap and an item is judged more than once. */
  batchOverlapNote?: string | undefined;
  /** The spend cap; absent for a judge that calls no model. */
  dailyCap?: DailyCapField | undefined;
}) {
  const mode = sample < 1 || Number.isNaN(sample) ? "sample" : "every";
  return (
    <EditorSection number={3} title="When it runs and what happens" testId="when-it-runs">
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

        {batchItems ? (
          <EditorRow label="Runs on" testId="batch-runs-on">
            <VStack align="start" gap={1}>
              <Text textStyle="sm" color="fg.muted">
                {`Every match in the batch, up to 10,000 ${batchItems}.`}
              </Text>
              {batchLimitNote && (
                <Text textStyle="sm" color="fg.warning" data-testid="batch-limit-note">
                  {batchLimitNote}
                </Text>
              )}
              {batchOverlapNote && (
                <Text textStyle="sm" color="fg.warning" data-testid="batch-overlap-note">
                  {batchOverlapNote}
                </Text>
              )}
            </VStack>
          </EditorRow>
        ) : (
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
        )}

        {followUps ? (
          <EditorRow label="Follow-up actions" testId="follow-up-actions">
            {followUps}
          </EditorRow>
        ) : (
          <FollowUpActions isBatch={batchItems !== undefined} />
        )}

        {dailyCap && (
          <EditorRow label="Daily cap" testId="daily-cap-row">
            <DailyCap cap={dailyCap} />
          </EditorRow>
        )}
      </VStack>
    </EditorSection>
  );
}
