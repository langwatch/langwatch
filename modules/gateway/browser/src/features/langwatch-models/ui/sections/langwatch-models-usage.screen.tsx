import { FilterChips } from "@langwatch/design-system/filter-chips";
import { Money } from "@langwatch/design-system/money";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Text, VStack } from "@langwatch/design-system/primitives";
import {
  StatTile,
  StatTileFigure,
  StatTileGrid,
  StatTileSkeleton,
} from "@langwatch/design-system/stat-tile";
import { nowEpochMs } from "@langwatch/time";
import { BarChart3, ServerOff } from "lucide-react";

import { useGatewayRouter } from "../../../../behavior/gateway-router.ts";
import { GatewayErrorPanel } from "../../../../ui/elements/gateway-error-panel.tsx";
import { ListSkeleton } from "../../../../ui/elements/list-skeleton.tsx";
import AiGatewayLayout from "../../../../ui/sections/gateway-layout.tsx";
import { useLangWatchModelsUsage } from "../../behavior/use-langwatch-models-usage.ts";
import { callsText } from "../../model/usage-figures.ts";
import { USAGE_RANGES, usageDaysOf, usageRangeOf, usageWindowOf } from "../../model/usage-range.ts";
import { ModelsUsageChart } from "../blocks/models-usage-chart.tsx";
import { ModelsUsageTables } from "../blocks/models-usage-tables.tsx";
import { ModelsCreditSlot } from "../elements/models-credit-slot.tsx";

const RANGE_CHIPS = USAGE_RANGES.map(({ value, label }) => ({ value, label }));

const FOOTNOTE =
  "Days are in UTC. Your invoice counts these same records; free usage and usage from before billing started are not invoiced.";

/** Usage of LangWatch's own models: spend and calls over a range of whole UTC days. */
export default function LangWatchModelsUsageScreen() {
  const router = useGatewayRouter();
  const range = usageRangeOf({ value: router.query.range });
  const query = useLangWatchModelsUsage({ range });
  const days = usageDaysOf({ window: usageWindowOf({ range, nowMs: nowEpochMs() }) });
  const usage = query.data;

  const setRange = (next: string) => {
    router.push(`?range=${usageRangeOf({ value: next })}`);
  };

  return (
    <AiGatewayLayout pageTitle="Usage">
      <>
        <PageLayout.Header>
          <PageLayout.Heading>Usage</PageLayout.Heading>
        </PageLayout.Header>
        <PageLayout.Container>
          <VStack align="stretch" gap={6}>
            <FilterChips
              groupLabel="Time range"
              value={range}
              items={RANGE_CHIPS}
              onChange={setRange}
            />
            {query.isLoading && (
              <>
                <StatTileSkeleton columns={3} count={2} />
                <ListSkeleton />
              </>
            )}
            {!query.isLoading && query.isError && (
              <GatewayErrorPanel
                title="Failed to load usage"
                error={query.error}
                onRetry={() => query.refetch()}
              />
            )}
            {usage?.outcome === "unavailable" && (
              <NoDataInfoBlock
                title="Usage is not recorded on this installation."
                icon={<ServerOff size={32} />}
              />
            )}
            {usage?.outcome === "read" && usage.totalCalls === 0 && (
              <NoDataInfoBlock
                title="No usage in this period"
                description="Spend shows up here after the first call to one of LangWatch's models."
                icon={<BarChart3 size={32} />}
              />
            )}
            {usage?.outcome === "read" && usage.totalCalls > 0 && (
              <>
                <StatTileGrid columns={3}>
                  <StatTile variant="showcase" label="Spend">
                    <StatTileFigure>
                      <Money amount={Number(usage.totalUsd)} currency="USD" />
                    </StatTileFigure>
                  </StatTile>
                  <StatTile variant="showcase" label="Calls">
                    <StatTileFigure>{callsText({ calls: usage.totalCalls })}</StatTileFigure>
                  </StatTile>
                  <ModelsCreditSlot credit={void 0} />
                </StatTileGrid>
                <ModelsUsageChart days={days} byDay={usage.byDay} />
                <ModelsUsageTables usage={usage} />
              </>
            )}
            {usage?.outcome === "read" && (
              <Text fontSize="xs" color="fg.muted" data-testid="models-usage-footnote">
                {FOOTNOTE}
                {usage.coverage === "visible_projects" &&
                  " You see the projects you have access to."}
              </Text>
            )}
          </VStack>
        </PageLayout.Container>
      </>
    </AiGatewayLayout>
  );
}
