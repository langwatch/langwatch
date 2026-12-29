import { PageLayout } from "@langwatch/design-system/page-layout";
import { Box, Button, Heading, HStack, VStack } from "@langwatch/design-system/primitives";
import { ArrowLeft } from "lucide-react";
import { useEffect, useRef } from "react";

import { useCompareColumns } from "../../../behavior/experiments/use-compare-columns.ts";
import { useMinuteClock } from "../../../behavior/experiments/use-minute-clock.ts";
import { compareRowsOf } from "../../../model/experiments/experiment-compare-rows.ts";
import { compareSummaryOf } from "../../../model/experiments/experiment-compare-summary.ts";
import { experimentPathOf } from "../../../model/experiments/experiment-list-paths.ts";
import type { ExperimentListRow } from "../../../model/experiments/experiment-list-row.ts";
import { FullWidthListPageContent } from "../../../ui/elements/ui/layouts/full-width-list-page-content.tsx";
import { ExperimentCompareNotice } from "../../blocks/experiments/experiment-compare-notice.tsx";
import { ExperimentCompareTable } from "../../blocks/experiments/experiment-compare-table.tsx";

/**
 * The picked experiments side by side, one column each: the latest finished run's numbers, and one
 * sentence on who leads or why nothing can be ranked. Takes the page until "Back".
 */
export function ExperimentCompareView({
  projectId,
  projectSlug,
  experiments,
  listedIds,
  onBack,
}: {
  projectId: string;
  projectSlug: string;
  experiments: ExperimentListRow[];
  /** The picks whose row is the list's current copy. */
  listedIds: ReadonlySet<string>;
  onBack: () => void;
}) {
  const { columns, retry } = useCompareColumns({ projectId, experiments, listedIds });
  const nowMs = useMinuteClock();
  const heading = useRef<HTMLHeadingElement>(null);
  // Opening moves focus here, so the keyboard lands on the comparison, not on the list behind it.
  useEffect(() => heading.current?.focus(), []);
  const ready = columns.filter((column) => column.state === "ready");
  const failed = columns.filter(
    (column) => column.state === "failed" || column.state === "setup-failed",
  );
  const loading = columns.some((column) => column.state === "loading");
  // While a column is still on its way a verdict could change: the numbers show, nobody is crowned.
  const rows = compareRowsOf(ready, { rank: !loading });
  const byId = new Map(experiments.map((row) => [row.id, row]));
  return (
    <Box width="full">
      <PageLayout.Header>
        <PageLayout.Heading>Experiments</PageLayout.Heading>
      </PageLayout.Header>
      <FullWidthListPageContent>
        <VStack width="full" align="stretch" gap={4}>
          <HStack gap={3} justify="space-between">
            <Heading ref={heading} tabIndex={-1} as="h2" size="md">
              Compare experiments
            </Heading>
            <Button size="sm" variant="outline" onClick={onBack}>
              <ArrowLeft size={14} aria-hidden />
              Back to experiments
            </Button>
          </HStack>
          {loading ? null : (
            <ExperimentCompareNotice summary={compareSummaryOf({ ready, failed, rows })} />
          )}
          <ExperimentCompareTable
            columns={columns}
            rows={rows}
            nowMs={nowMs}
            onRetry={retry}
            hrefOf={(id) => experimentPathOf({ projectSlug, experiment: byId.get(id)! })}
          />
        </VStack>
      </FullWidthListPageContent>
    </Box>
  );
}
