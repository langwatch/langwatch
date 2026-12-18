import { PageLayout } from "@langwatch/design-system/page-layout";
import { Box, Grid, Spacer, VStack } from "@langwatch/design-system/primitives";
import { LANGWATCH_MODELS_DOCS_URL } from "@langwatch/gateway-contract";
import { LANGWATCH_HOSTED_MODELS } from "@langwatch/model-provider-contract";
import { nowEpochMs } from "@langwatch/time";
import { BookOpen } from "lucide-react";

import { isPermissionRefusal } from "../../../../model/permission-refusal.ts";
import AiGatewayLayout from "../../../../ui/sections/gateway-layout.tsx";
import { useFreeAllowance } from "../../behavior/use-free-allowance.ts";
import { useLangWatchModelsUsage } from "../../behavior/use-langwatch-models-usage.ts";
import {
  type ModelsApiAvailability,
  useModelsApiAvailability,
} from "../../behavior/use-models-api-enabled.ts";
import { usageWindowOf } from "../../model/usage-range.ts";
import { ModelsQuickstart } from "../blocks/models-quickstart.tsx";
import {
  ModelsSummaryStrip,
  type FreeAllowanceFigure,
  type SpentFigure,
  type StripFigure,
} from "../blocks/models-summary-strip.tsx";
import { HostedModelCard } from "../elements/hosted-model-card.tsx";

function spentFigureOf({
  query,
}: {
  query: ReturnType<typeof useLangWatchModelsUsage>;
}): StripFigure<SpentFigure> {
  if (query.isPending) return { state: "loading" };
  // A failed refetch hides the old figure, as the allowance tile and Usage do.
  if (query.isError && isPermissionRefusal(query.error))
    return { state: "refused", error: query.error };
  if (query.isError || query.data === void 0)
    return { state: "unavailable", retry: () => void query.refetch() };
  return {
    state: "read",
    value: { totalUsd: query.data.totalUsd, isPartial: query.data.coverage === "visible_projects" },
  };
}

function allowanceFigureOf({
  query,
}: {
  query: ReturnType<typeof useFreeAllowance>;
}): StripFigure<FreeAllowanceFigure> {
  if (query.isPending) return { state: "loading" };
  if (query.isError && isPermissionRefusal(query.error))
    return { state: "refused", error: query.error };
  if (query.isError || query.data === void 0)
    return { state: "unavailable", retry: () => void query.refetch() };
  if (query.data.allowance === null) return { state: "none" };
  return { state: "read", value: query.data.allowance };
}

function OverviewHeader() {
  return (
    <PageLayout.Header>
      <PageLayout.Heading>Models</PageLayout.Heading>
      <Spacer />
      <PageLayout.HeaderButton asChild>
        <a href={LANGWATCH_MODELS_DOCS_URL} target="_blank" rel="noopener noreferrer">
          <BookOpen size={14} /> Docs
        </a>
      </PageLayout.HeaderButton>
    </PageLayout.Header>
  );
}

/** Self-hosted cannot call these models: no cloud prices, allowance or spend, one line. */
function SelfHostedOverview({ availability }: { availability: ModelsApiAvailability }) {
  return (
    <AiGatewayLayout pageTitle="Models">
      <>
        <OverviewHeader />
        <PageLayout.Container>
          <ModelsQuickstart availability={availability} />
        </PageLayout.Container>
      </>
    </AiGatewayLayout>
  );
}

function CloudOverview({ availability }: { availability: ModelsApiAvailability }) {
  const window = usageWindowOf({ range: "mtd", nowMs: nowEpochMs() });
  const usage = useLangWatchModelsUsage({ window });
  const allowance = useFreeAllowance();

  return (
    <AiGatewayLayout pageTitle="Models">
      <>
        <OverviewHeader />
        <PageLayout.Container>
          <VStack align="stretch" gap={6}>
            <ModelsSummaryStrip
              spent={spentFigureOf({ query: usage })}
              allowance={allowanceFigureOf({ query: allowance })}
            />
            {/* By the width the cards have, not the window's: an open Langy panel takes some. */}
            <Box containerType="inline-size">
              <Grid
                gridTemplateColumns="1fr"
                gap={3}
                css={{
                  "@container (width >= 520px)": { gridTemplateColumns: "repeat(2, 1fr)" },
                  "@container (width >= 1000px)": { gridTemplateColumns: "repeat(4, 1fr)" },
                }}
                data-testid="hosted-models"
              >
                {LANGWATCH_HOSTED_MODELS.map((model) => (
                  <HostedModelCard
                    key={model.id}
                    model={model}
                    today={window.toDay}
                    canCopyId={availability.state === "available"}
                  />
                ))}
              </Grid>
            </Box>
            <ModelsQuickstart availability={availability} />
          </VStack>
        </PageLayout.Container>
      </>
    </AiGatewayLayout>
  );
}

/** The Models overview: what is spent, the four hosted models, and the first call. */
export default function LangWatchModelsOverviewScreen() {
  const availability = useModelsApiAvailability();
  if (availability.state === "not-on-cloud")
    return <SelfHostedOverview availability={availability} />;
  return <CloudOverview availability={availability} />;
}
