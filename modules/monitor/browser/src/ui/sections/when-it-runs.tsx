/**
 * The editor's "When it runs and what happens" section: whether it judges every match or a
 * sample, and the follow-up actions a peer lends. The daily cap sits on the cost strip; the
 * version an evaluation follows is pinned from History.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { Checkbox } from "@langwatch/design-system/checkbox";
import { InputGroup } from "@langwatch/design-system/input-group";
import { Box, Field, HStack, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import { SimpleSlider } from "@langwatch/design-system/slider";
import { useState, type ReactNode } from "react";

import type { LangyMark } from "../../behavior/langy/langy-marks.ts";
import { EditorRow } from "../elements/editor-row.tsx";
import { EditorSection } from "../elements/editor-section.tsx";
import { LangyLight } from "../elements/langy-light.tsx";

const RUN_MODES = [
  { value: "every", label: "Every match" },
  { value: "sample", label: "Sample" },
];

/** What a result can set off, drawn disabled while no module lends the row. */
const FOLLOW_UPS = ["Send alert", "Add to dataset", "Add a label"];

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
  // The text as typed, shown while it is this sample's: one written from elsewhere shows instead.
  const [typed, setTyped] = useState({ text: percentText(sample), sample });
  const text = Object.is(typed.sample, sample) ? typed.text : percentText(sample);
  const write = (next: { text: string; sample: number }) => {
    setTyped(next);
    onChange(next.sample);
  };
  const percent = Number.isNaN(sample) ? 0 : Math.min(100, Math.max(0, sample * 100));
  return (
    <Field.Root invalid={!!error} width="auto">
      <HStack gap={3}>
        <Box width="110px" opacity={isSample ? 1 : 0.4}>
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
              write({ text: String(next), sample: next / 100 });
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
                const percentage = Number(event.target.value);
                write({
                  text: event.target.value,
                  sample: Number.isFinite(percentage) ? percentage / 100 : Number.NaN,
                });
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
    <EditorRow
      label="Follow-up"
      testId="follow-up-actions"
      helper="These cannot be set up here yet."
    >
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
  sampleMark,
  followUps,
  batchItems,
  batchLimitNote,
  batchOverlapNote,
}: {
  sample: number;
  onSampleChange: (sample: number) => void;
  sampleError?: string | undefined;
  /** Whether the sample is what Langy wrote, with its Keep and Undo. */
  sampleMark: LangyMark;
  /** The follow-up actions row a peer lends; absent, the row says it cannot be set up yet. */
  followUps?: ReactNode;
  /** At batch level, what a batch judges ("traces"): every match, never a sample. */
  batchItems?: string | undefined;
  /** At batch level, said when a window matches more than one batch judges. */
  batchLimitNote?: string | undefined;
  /** At batch level, said when windows overlap and an item is judged more than once. */
  batchOverlapNote?: string | undefined;
}) {
  const mode = sample < 1 || Number.isNaN(sample) ? "sample" : "every";
  return (
    <EditorSection number={3} title="When it runs and what happens" testId="when-it-runs">
      <VStack align="stretch" gap={2}>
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
            <LangyLight mark={sampleMark} label="sample" testId="langy-sample">
              <HStack gap={2} flexWrap="wrap" minWidth={0}>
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
              </HStack>
            </LangyLight>
          </EditorRow>
        )}

        {followUps ? (
          <EditorRow label="Follow-up" testId="follow-up-actions">
            {followUps}
          </EditorRow>
        ) : (
          <FollowUpActions />
        )}
      </VStack>
    </EditorSection>
  );
}
