import { Text, VStack } from "@langwatch/design-system/primitives";

import { plural } from "../../../model/experiments/plural.ts";

/** "12 runs", and under it "2 targets" where the run recorded them. */
export function ExperimentRunsCell({
  runs,
  targets,
}: {
  runs: number;
  targets: number | undefined;
}) {
  return (
    <VStack align="start" gap={0}>
      <Text textStyle="bodySm">{plural({ count: runs, noun: "run" })}</Text>
      {targets !== undefined && (
        <Text textStyle="caption" color="fg.muted" whiteSpace="nowrap">
          {plural({ count: targets, noun: "target" })}
        </Text>
      )}
    </VStack>
  );
}
