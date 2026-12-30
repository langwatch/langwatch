/**
 * Carries whether the chart grid shows its cards as one column down to each card's frame, so
 * only a stacked card changes how its tables lay out. Outside a grid nothing is stacked.
 * @see modules/analytics/specs/dashboard-narrow-screens.feature
 */

import { createContext, useContext } from "react";

export const ChartGridStackedContext = createContext(false);

/** True while the grid around this card shows its cards as one full-width column. */
export function useChartGridStacked(): boolean {
  return useContext(ChartGridStackedContext);
}
