import { Banner } from "@langwatch/design-system/banner";
import { Text } from "@langwatch/design-system/primitives";

import type { CompareSummary } from "../../../model/experiments/experiment-compare-summary.ts";

const STATUS = { best: "success", tie: "info", blocked: "warning" } as const;

/** The sentence that says who is best, that nobody is, or why nothing can be ranked. */
export function ExperimentCompareNotice({ summary }: { summary: CompareSummary }) {
  return (
    <Banner status={STATUS[summary.tone]} placement="inline" title={summary.title}>
      {summary.reasons.map((reason) => (
        <Text key={reason} textStyle="bodySm">
          {reason}
        </Text>
      ))}
    </Banner>
  );
}
