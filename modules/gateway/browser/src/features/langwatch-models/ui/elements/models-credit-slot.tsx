import { Money } from "@langwatch/design-system/money";
import { StatTile, StatTileFigure } from "@langwatch/design-system/stat-tile";

import type { ModelsCreditBalance } from "../../model/models-credit.ts";

/** Where a prepaid credit balance will sit. With no balance to show it renders nothing at all. */
export function ModelsCreditSlot({ credit }: { credit?: ModelsCreditBalance | undefined }) {
  if (credit === void 0) return null;
  return (
    <StatTile variant="showcase" label="Credit left" data-testid="models-credit-slot">
      <StatTileFigure>
        <Money amount={Number(credit.balanceUsd)} currency="USD" />
      </StatTileFigure>
    </StatTile>
  );
}
