import { Money } from "@langwatch/design-system/money";
import { Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import { StatTile, StatTileFigure, StatTileGrid } from "@langwatch/design-system/stat-tile";

import type { ModelsCreditBalance } from "../../model/models-credit.ts";
import { ModelsCreditSlot } from "../elements/models-credit-slot.tsx";

/** One figure of the strip: on its way, not available, or read. Never a zero in place of either. */
export type StripFigure<Value> =
  | Readonly<{ state: "loading" }>
  | Readonly<{ state: "unavailable" }>
  | Readonly<{ state: "none" }>
  | Readonly<{ state: "read"; value: Value }>;

export type FreeAllowanceFigure = Readonly<{ budgetUsd: number; remainingUsd: number }>;

function FigureSkeleton({ label }: { label: string }) {
  return (
    <StatTile variant="showcase" label={label} aria-busy="true">
      <Skeleton height="5" width="24" />
    </StatTile>
  );
}

function freeAllowanceText({ allowance }: { allowance: FreeAllowanceFigure }): string {
  return `${allowance.remainingUsd.toFixed(2)} of ${allowance.budgetUsd.toFixed(2)} USD left`;
}

/** Spend this month, what is left of the free allowance, and where a credit balance will sit. */
export function ModelsSummaryStrip({
  spent,
  allowance,
  credit,
}: {
  spent: StripFigure<string>;
  allowance: StripFigure<FreeAllowanceFigure>;
  credit?: ModelsCreditBalance | undefined;
}) {
  return (
    <VStack align="stretch" gap={2} data-testid="models-summary-strip">
      <StatTileGrid columns={3}>
        <ModelsCreditSlot credit={credit} />
        {spent.state === "loading" && <FigureSkeleton label="Spent this month" />}
        {spent.state === "read" && (
          <StatTile variant="showcase" label="Spent this month">
            <StatTileFigure>
              <Money amount={Number(spent.value)} currency="USD" />
            </StatTileFigure>
          </StatTile>
        )}
        {allowance.state === "loading" && <FigureSkeleton label="Free for evals" />}
        {allowance.state === "read" && (
          <StatTile variant="showcase" label="Free for evals">
            <StatTileFigure>{freeAllowanceText({ allowance: allowance.value })}</StatTileFigure>
          </StatTile>
        )}
      </StatTileGrid>
      {spent.state === "unavailable" && (
        <Text fontSize="sm" color="fg.muted">
          Spend this month could not be read just now.
        </Text>
      )}
      {allowance.state === "unavailable" && (
        <Text fontSize="sm" color="fg.muted">
          The free allowance could not be read just now.
        </Text>
      )}
    </VStack>
  );
}
