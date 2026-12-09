/**
 * The blocks the chips add beyond the note and the parameters: the simulation models,
 * the repeat count, and the run order.
 * @see specs/features/agent-testing/run-dialog.feature
 */

import { Box, Grid, HStack, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { Switch } from "@langwatch/design-system/switch";
import { MAX_REPEAT_COUNT } from "@langwatch/suite-contract";

import {
  type JudgeTraceWaitInput,
  judgeTraceWaitErrorsOf,
} from "../../../../model/judge-trace-wait.ts";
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

/** Whether the plan waits for each scenario to finish before it starts the next. */
export function RunOneAtATimeSection({
  checked,
  onChange,
  onRemove,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  onRemove: () => void;
}) {
  return (
    <VStack align="stretch" gap={0} data-testid="run-dialog-one-at-a-time">
      <FieldLabel>
        Run one at a time
        <RemoveBlockButton label="Remove run one at a time" onClick={onRemove} />
      </FieldLabel>
      <HStack
        gap={3}
        align="start"
        borderWidth="1px"
        borderColor="border"
        borderRadius="lg"
        paddingX={3}
        paddingY={2.5}
        textStyle="bodySm"
      >
        <Switch
          size="sm"
          marginTop={0.5}
          checked={checked}
          onCheckedChange={(details) => onChange(details.checked)}
          inputProps={{
            "aria-label": "Run one at a time",
            "aria-describedby": "run-dialog-one-at-a-time-help",
          }}
        />
        <Text id="run-dialog-one-at-a-time-help" color="fg.muted">
          Waits for each scenario to finish before starting the next. Use when scenarios share test
          data.
        </Text>
      </HStack>
    </VStack>
  );
}
