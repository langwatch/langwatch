import { Text, VStack } from "@langwatch/design-system/primitives";

import { plural } from "../../../model/experiments/plural.ts";
import { CentredEmpty } from "./centred-empty.tsx";

/** "12 runs", and under it "2 targets" where the run recorded them; a centred dash for none. */
export function ExperimentRunsCell({
  runs,
  targets,
}: {
  runs: number;
  targets: number | undefined;
}) {
  if (runs === 0) return <CentredEmpty label="No runs yet" />;
  return (
    <VStack align="start" gap={0}>
      <Text textStyle="bodySm" fontVariantNumeric="tabular-nums" whiteSpace="nowrap">
        {plural({ count: runs, noun: "run" })}
      </Text>
      {targets !== undefined && (
        <Text textStyle="caption" color="fg.muted" whiteSpace="nowrap">
          {plural({ count: targets, noun: "target" })}
        </Text>
      )}
    </VStack>
  );
}
