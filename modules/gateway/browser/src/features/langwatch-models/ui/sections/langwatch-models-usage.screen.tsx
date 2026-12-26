import { FilterChips } from "@langwatch/design-system/filter-chips";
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
import { BarChart3 } from "lucide-react";

import { useGatewayRouter } from "../../../../behavior/gateway-router.ts";
import { useGatewayHost } from "../../../../model/gateway-host.ts";
import { isPermissionRefusal } from "../../../../model/permission-refusal.ts";
import { GatewayErrorPanel } from "../../../../ui/elements/gateway-error-panel.tsx";
import { ListSkeleton } from "../../../../ui/elements/list-skeleton.tsx";
import AiGatewayLayout from "../../../../ui/sections/gateway-layout.tsx";
import { useLangWatchModelsUsage } from "../../behavior/use-langwatch-models-usage.ts";
import {
  type ModelsApiAvailability,
  useModelsApiAvailability,
} from "../../behavior/use-models-api-enabled.ts";
import { callsText, usdText } from "../../model/usage-figures.ts";
import { USAGE_RANGES, usageDaysOf, usageRangeOf, usageWindowOf } from "../../model/usage-range.ts";
import { ModelsQuickstart } from "../blocks/models-quickstart.tsx";
import { ModelsUsageChart } from "../blocks/models-usage-chart.tsx";
import { ModelsUsageTables } from "../blocks/models-usage-tables.tsx";

const RANGE_CHIPS = USAGE_RANGES.map(({ value, label }) => ({ value, label }));

const FOOTNOTE =
  "Days are in UTC. Your invoice counts these same records; free usage, usage paid from prepaid credits and usage from before billing started are not invoiced.";

/** Self-hosted cannot call these models, so there is no usage to read: the cloud-only line. */
function SelfHostedUsage({ availability }: { availability: ModelsApiAvailability }) {
  return (
    <AiGatewayLayout pageTitle="Usage">
      <>
        <PageLayout.Header>
          <PageLayout.Heading>Usage</PageLayout.Heading>
        </PageLayout.Header>
        <PageLayout.Container>
          <ModelsQuickstart availability={availability} />
        </PageLayout.Container>
      </>
    </AiGatewayLayout>
  );
}

/** Usage of LangWatch's own models: spend and calls over a range of whole UTC days. */
export default function LangWatchModelsUsageScreen() {
  const availability = useModelsApiAvailability();
  if (availability.state === "not-on-cloud") {
    return <SelfHostedUsage availability={availability} />;
  }
  return <CloudUsage />;
}

function CloudUsage() {
  const router = useGatewayRouter();
  const host = useGatewayHost();
  const range = usageRangeOf({ value: router.query.range });
  const window = usageWindowOf({ range, nowMs: nowEpochMs() });
  const query = useLangWatchModelsUsage({ window });
  const days = usageDaysOf({ window });
  // A failed refetch replaces the figures, so old numbers never sit beside the error.
  const usage = query.isError ? void 0 : query.data;
  // A missing grant is not a window to change: the chips would offer nothing.
  const isRefused = query.isError && isPermissionRefusal(query.error);

  const setRange = (next: string) => {
    // Every other parameter stays: a pending `?org=` is how the shell knows to switch.
    host.setQuery({ ...host.route().query, range: usageRangeOf({ value: next }) });
  };

  return (
    <AiGatewayLayout pageTitle="Usage">
      <>
        <PageLayout.Header>
          <PageLayout.Heading>Usage</PageLayout.Heading>
        </PageLayout.Header>
        <PageLayout.Container>
          <VStack align="stretch" gap={6}>
            {!isRefused && (
              <FilterChips
                groupLabel="Time range"
                value={range}
                items={RANGE_CHIPS}
                onChange={setRange}
              />
            )}
            {query.isPending && (
              <>
                <StatTileSkeleton columns={2} />
                <ListSkeleton />
              </>
            )}
            {query.isError && (
              <GatewayErrorPanel
                title="Failed to load usage"
                error={query.error}
                onRetry={() => query.refetch()}
              />
            )}
            {usage !== void 0 && usage.totalCalls === 0 && (
              <NoDataInfoBlock
                title="No usage in this period"
                description="Spend shows up here after the first call to one of LangWatch's models."
                icon={<BarChart3 size={32} />}
              />
            )}
            {usage !== void 0 && usage.totalCalls > 0 && (
              <>
                <StatTileGrid columns={2}>
                  <StatTile variant="showcase" label="Spend">
                    <StatTileFigure>{usdText({ usd: Number(usage.totalUsd) })}</StatTileFigure>
                  </StatTile>
                  <StatTile variant="showcase" label="Calls">
                    <StatTileFigure>{callsText({ calls: usage.totalCalls })}</StatTileFigure>
                  </StatTile>
                </StatTileGrid>
                <ModelsUsageChart days={days} byDay={usage.byDay} />
                <ModelsUsageTables usage={usage} />
              </>
            )}
            {usage !== void 0 && (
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
