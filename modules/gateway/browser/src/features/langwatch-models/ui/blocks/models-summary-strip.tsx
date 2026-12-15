import { Button, Grid, HStack, Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import { StatTile, StatTileFigure } from "@langwatch/design-system/stat-tile";
import { FREE_ALLOWANCE_LABEL, freeAllowanceText } from "@langwatch/instant-eval-client";

import type { ModelsCreditBalance } from "../../model/models-credit.ts";
import { usdText } from "../../model/usage-figures.ts";
import { ModelsCreditSlot } from "../elements/models-credit-slot.tsx";

/** One figure of the strip: on its way, not available, or read. Never a zero in place of either. */
export type StripFigure<Value> =
  | Readonly<{ state: "loading" }>
  | Readonly<{ state: "unavailable"; retry: () => void }>
  | Readonly<{ state: "none" }>
  | Readonly<{ state: "read"; value: Value }>;

/** The month's spend, and whether it covers only the projects the reader may see. */
export type SpentFigure = Readonly<{ totalUsd: string; isPartial: boolean }>;

export type FreeAllowanceFigure = Readonly<{ budgetUsd: number; remainingUsd: number }>;

/** The line that says a figure is missing, with the way to ask for it again. */
function UnavailableLine({ text, retry }: { text: string; retry: () => void }) {
  return (
    <HStack gap={2}>
      <Text fontSize="sm" color="fg.muted">
        {text}
      </Text>
      <Button size="xs" variant="outline" onClick={retry}>
        Retry
      </Button>
    </HStack>
  );
}

function FigureSkeleton({ label }: { label: string }) {
  return (
    <StatTile variant="showcase" label={label} aria-busy="true">
      <Skeleton height="5" width="24" />
    </StatTile>
  );
}

/** Spend this month, what is left of the free allowance, and where a credit balance will sit. */
export function ModelsSummaryStrip({
  spent,
  allowance,
  credit,
}: {
  spent: StripFigure<SpentFigure>;
  allowance: StripFigure<FreeAllowanceFigure>;
  credit?: ModelsCreditBalance | undefined;
}) {
  return (
    <VStack align="stretch" gap={2} data-testid="models-summary-strip">
      {/* Wide enough for "1.00 of 1.00 USD left", so a narrow page wraps a tile, not the text. */}
      <Grid gridTemplateColumns="repeat(auto-fit, minmax(min(100%, 240px), 1fr))" gap={3}>
        <ModelsCreditSlot credit={credit} />
        {spent.state === "loading" && <FigureSkeleton label="Spent this month" />}
        {spent.state === "read" && (
          <StatTile variant="showcase" label="Spent this month">
            <StatTileFigure>{usdText({ usd: Number(spent.value.totalUsd) })}</StatTileFigure>
          </StatTile>
        )}
        {allowance.state === "loading" && <FigureSkeleton label={FREE_ALLOWANCE_LABEL} />}
        {allowance.state === "read" && (
          <StatTile variant="showcase" label={FREE_ALLOWANCE_LABEL}>
            <StatTileFigure>{freeAllowanceText(allowance.value)}</StatTileFigure>
          </StatTile>
        )}
      </Grid>
      {spent.state === "read" && spent.value.isPartial && (
        <Text fontSize="xs" color="fg.muted" data-testid="models-spend-partial-note">
          Spent this month covers the projects you have access to.
        </Text>
      )}
      {spent.state === "unavailable" && (
        <UnavailableLine text="Spend this month could not be read just now." retry={spent.retry} />
      )}
      {allowance.state === "unavailable" && (
        <UnavailableLine
          text="The free allowance could not be read just now."
          retry={allowance.retry}
        />
      )}
    </VStack>
  );
}
