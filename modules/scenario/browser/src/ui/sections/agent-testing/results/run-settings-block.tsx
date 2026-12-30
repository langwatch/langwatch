/**
 * What the selected run was configured with, under the header line.
 * @see specs/features/agent-testing/results-tabs.feature
 * @see specs/features/agent-testing/comparison-mode.feature
 */

import { Card } from "@langwatch/design-system/card";
import { Box, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { parameterValueText } from "@langwatch/scenario-contract";
import type { ReactNode } from "react";

import { LLMModelDisplay } from "../../../../behavior/lent-model-provider.tsx";
import { TargetMark } from "../../../elements/agent-testing/shared/target-mark.tsx";
import type { RunSettingParameter, RunSettings } from "./run-settings.ts";
import type { BatchTarget } from "./use-batch-targets.ts";

/**
 * What a model row says when the run recorded no model at all.
 */
export const PROJECT_DEFAULT_MODEL = "Project default model";

const LABEL_WIDTH = "104px";

/**
 * The line every row of the block stands on.
 */
const ROW_HEIGHT = "18px";

function SettingRow({
  label,
  testId,
  children,
}: {
  label: string;
  testId: string;
  children: ReactNode;
}) {
  return (
    <HStack align="center" gap={3} width="full" minHeight={ROW_HEIGHT} data-testid={testId}>
      <Text
        textStyle="caption"
        color="fg.muted"
        width={LABEL_WIDTH}
        minWidth={LABEL_WIDTH}
        flexShrink={0}
      >
        {label}
      </Text>
      <Box minWidth={0} display="flex" alignItems="center" minHeight={ROW_HEIGHT}>
        {children}
      </Box>
    </HStack>
  );
}

function ModelRow({
  label,
  testId,
  model,
}: {
  label: string;
  testId: string;
  model: string | null;
}) {
  return (
    <SettingRow label={label} testId={testId}>
      {model ? (
        <Box textStyle="caption">
          <LLMModelDisplay model={model} />
        </Box>
      ) : (
        <Text textStyle="caption" color="fg.muted">
          {PROJECT_DEFAULT_MODEL}
        </Text>
      )}
    </SettingRow>
  );
}

/** One parameter as a chip: a literal, so it reads in a monospace font. */
function ParameterChip({ name, value }: { name: string; value: string }) {
  return (
    <Text
      as="code"
      fontFamily="mono"
      textStyle="caption"
      background="bg.muted"
      borderRadius="sm"
      paddingX={1.5}
      paddingY={0.5}
    >
      {`${name} = ${value}`}
    </Text>
  );
}

/** The overrides a target alone carried, as the block prints them. */
function overridesOf(target: BatchTarget): RunSettingParameter[] {
  return Object.entries(target.parameters ?? {})
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => ({ name, value: parameterValueText(value) }));
}

/**
 * The targets the run went against, one line each: the mark of the kind of agent behind
 * it, its name, and its parameters as chips.
 */
function TargetsRow({
  targets,
  isComparison,
  parametersOf,
  instanceOf,
}: {
  targets: BatchTarget[];
  /** Whether the run went against more than one target. */
  isComparison: boolean;
  parametersOf: (target: BatchTarget) => RunSettingParameter[];
  /** The connected agent instance that served the target, when one did. */
  instanceOf: (target: BatchTarget) => string | undefined;
}) {
  return (
    <SettingRow label="Targets" testId="run-settings-targets">
      <VStack align="stretch" gap={1} paddingY="1px">
        {targets.map((target) => (
          <HStack
            key={target.key}
            gap={2}
            flexWrap="wrap"
            minHeight={ROW_HEIGHT}
            data-testid={`run-settings-target-${target.key}`}
          >
            <TargetMark
              kind={target.kind}
              color={isComparison ? target.color : undefined}
              testId={`run-settings-mark-${target.key}`}
            />
            <Text textStyle="caption">{target.name}</Text>
            {target.environmentLabel ? (
              <Text
                textStyle="caption"
                color="fg.muted"
                data-testid={`run-settings-target-environment-${target.key}`}
              >
                {target.environmentLabel}
              </Text>
            ) : null}
            {instanceOf(target) ? (
              <Text
                textStyle="caption"
                color="fg.muted"
                data-testid={`run-settings-target-instance-${target.key}`}
              >
                {`served by ${instanceOf(target)}`}
              </Text>
            ) : null}
            {parametersOf(target).map((parameter) => (
              <ParameterChip key={parameter.name} name={parameter.name} value={parameter.value} />
            ))}
          </HStack>
        ))}
      </VStack>
    </SettingRow>
  );
}

export function RunSettingsBlock({
  settings,
  targets,
  startedLabel,
  startedByLabel,
}: {
  settings: RunSettings;
  /** The targets of the run, in order and in colour. */
  targets: BatchTarget[];
  /** The date and the age of the run, or nothing when neither is known. */
  startedLabel: string | null;
  /**
   * Who started the run, in the words the reader knows them by, or nothing
   * when the run recorded no person. Never a placeholder.
   */
  startedByLabel: string | null;
}) {
  const startedRow = [startedLabel, startedByLabel]
    .filter((part): part is string => !!part)
    .join(" · ");
  // A comparison reads every value on the target lines and nothing under
  // them; a run against one target reads its overrides on the line and the
  // run-level values on their own row.
  const isComparison = targets.length > 1;
  const parametersOf = (target: BatchTarget) =>
    isComparison ? (settings.parametersByTarget.get(target.key) ?? []) : overridesOf(target);

  return (
    <Card variant="frame" padding="sm" data-testid="run-settings-block">
      <VStack align="stretch" gap={2} width="full">
        {startedRow ? (
          <SettingRow label="Started" testId="run-settings-started">
            <Text textStyle="caption">{startedRow}</Text>
          </SettingRow>
        ) : null}

        {targets.length > 0 ? (
          <TargetsRow
            targets={targets}
            isComparison={isComparison}
            parametersOf={parametersOf}
            instanceOf={(target) => settings.instanceByTarget.get(target.key)}
          />
        ) : null}

        {!isComparison && settings.parameters.length > 0 ? (
          <SettingRow label="Parameters" testId="run-settings-parameters">
            <HStack gap={2} flexWrap="wrap">
              {settings.parameters.map((parameter) => (
                <ParameterChip key={parameter.name} name={parameter.name} value={parameter.value} />
              ))}
            </HStack>
          </SettingRow>
        ) : null}

        {settings.repeatCount > 1 ? (
          <SettingRow label="Repeat" testId="run-settings-repeat">
            <Text textStyle="caption">{settings.repeatCount} times</Text>
          </SettingRow>
        ) : null}

        {settings.simulatorModel ? (
          <ModelRow
            label="Simulator model"
            testId="run-settings-simulator"
            model={settings.simulatorModel}
          />
        ) : null}

        <ModelRow label="Judge model" testId="run-settings-judge" model={settings.judgeModel} />
      </VStack>
    </Card>
  );
}
