/**
 * The blocks the chips add beyond the note and the parameters: the simulation models,
 * the repeat count, and the most runs in flight at once.
 * @see specs/features/agent-testing/run-dialog.feature
 */

import { Box, Grid, HStack, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { MAX_PARALLEL_RUNS, MAX_REPEAT_COUNT } from "@langwatch/suite-contract";

import {
  type JudgeTraceWaitInput,
  judgeTraceWaitErrorsOf,
} from "../../../../model/judge-trace-wait.ts";
import { maxParallelError } from "../../../../model/max-parallel.ts";
import {
  DIALOG_FIELD_STYLE,
  FieldLabel,
} from "../../../elements/agent-testing/shared/dialog-fields.tsx";
import { RemoveBlockButton } from "../../../elements/agent-testing/shared/remove-block-button.tsx";
import { JudgeTraceWaitSettings } from "../../../elements/judge-trace-wait-settings.tsx";
import { SimulationModelSelect } from "../../scenarios/simulation-model-select.tsx";

/** The model that plays the user, and the model that judges the runs. */
export function SimulationModelsSection({
  simulatorModel,
  judgeModel,
  onSimulatorChange,
  onJudgeChange,
  traceWait,
  onTraceWaitChange,
  onRemove,
}: {
  simulatorModel: string | null;
  judgeModel: string | null;
  onSimulatorChange: (model: string | null) => void;
  onJudgeChange: (model: string | null) => void;
  traceWait: JudgeTraceWaitInput;
  onTraceWaitChange: (traceWait: JudgeTraceWaitInput) => void;
  onRemove: () => void;
}) {
  return (
    <VStack align="stretch" gap={0} data-testid="run-dialog-models">
      <FieldLabel>
        Simulation models
        <RemoveBlockButton label="Remove the simulation models" onClick={onRemove} />
      </FieldLabel>
      <Grid templateColumns="1fr 1fr" gap={3}>
        <Box>
          <FieldLabel>User simulator</FieldLabel>
          <SimulationModelSelect
            featureKey="scenarios.user_simulator"
            value={simulatorModel}
            onChange={onSimulatorChange}
            size="sm"
          />
        </Box>
        <Box>
          <FieldLabel>Judge</FieldLabel>
          <SimulationModelSelect
            featureKey="scenarios.judge"
            value={judgeModel}
            onChange={onJudgeChange}
            size="sm"
          />
        </Box>
      </Grid>
      <Box marginTop={3}>
        <JudgeTraceWaitSettings
          value={traceWait}
          errors={judgeTraceWaitErrorsOf(traceWait)}
          onChange={onTraceWaitChange}
        />
      </Box>
    </VStack>
  );
}

/** How many times each scenario and target pair runs. */
export function RepeatCountSection({
  repeatCount,
  onChange,
  onRemove,
}: {
  repeatCount: number;
  onChange: (count: number) => void;
  onRemove: () => void;
}) {
  return (
    <VStack align="stretch" gap={0} data-testid="run-dialog-repeat">
      <FieldLabel>
        Run multiple times
        <RemoveBlockButton label="Remove the repeat count" onClick={onRemove} />
      </FieldLabel>
      <HStack
        gap={2}
        borderWidth="1px"
        borderColor="border"
        borderRadius="lg"
        paddingX={3}
        paddingY={2.5}
        textStyle="bodySm"
      >
        <Input
          {...DIALOG_FIELD_STYLE}
          type="number"
          width="56px"
          paddingX={2}
          textStyle="caption"
          aria-label="Repeat count"
          min={1}
          max={MAX_REPEAT_COUNT}
          value={repeatCount}
          onChange={(event) => onChange(Number(event.target.value))}
        />
        <Text color="fg.muted">times per scenario and target (max {MAX_REPEAT_COUNT})</Text>
      </HStack>
    </VStack>
  );
}

/** The most runs in flight at once; empty runs every scenario at once. */
export function RunMaxParallelSection({
  maxParallel,
  onChange,
  onRemove,
}: {
  maxParallel: string;
  onChange: (maxParallel: string) => void;
  onRemove: () => void;
}) {
  const error = maxParallelError(maxParallel);
  return (
    <VStack align="stretch" gap={0} data-testid="run-dialog-max-parallel">
      <FieldLabel>
        Max parallel runs
        <RemoveBlockButton label="Remove max parallel runs" onClick={onRemove} />
      </FieldLabel>
      <HStack
        gap={2}
        borderWidth="1px"
        borderColor={error ? "red.fg" : "border"}
        borderRadius="lg"
        paddingX={3}
        paddingY={2.5}
        textStyle="bodySm"
      >
        <Input
          {...DIALOG_FIELD_STYLE}
          type="number"
          width="72px"
          paddingX={2}
          textStyle="caption"
          aria-label="Max parallel runs"
          aria-describedby="run-dialog-max-parallel-help"
          placeholder="No limit"
          aria-invalid={error ? true : undefined}
          min={1}
          max={MAX_PARALLEL_RUNS}
          value={maxParallel}
          onChange={(event) => onChange(event.target.value)}
        />
        <Text color="fg.muted" flexShrink={0}>
          (max {MAX_PARALLEL_RUNS})
        </Text>
        <Text id="run-dialog-max-parallel-help" color={error ? "red.fg" : "fg.muted"}>
          {error ?? "Leave empty to run every scenario at once. 1 runs them one at a time."}
        </Text>
      </HStack>
    </VStack>
  );
}
