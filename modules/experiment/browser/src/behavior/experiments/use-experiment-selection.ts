import { useState } from "react";

import { isFull, toggledSelection } from "../../model/experiments/experiment-compare-selection.ts";
import type { ExperimentListRow } from "../../model/experiments/experiment-list-row.ts";

/**
 * The experiments ticked for a comparison. Whole rows are kept, so a pick survives a search or
 * another page that no longer lists it.
 */
export function useExperimentSelection() {
  const [selected, setSelected] = useState<ExperimentListRow[]>([]);
  return {
    selected,
    full: isFull(selected),
    has: (id: string) => selected.some((entry) => entry.id === id),
    toggle: (row: ExperimentListRow) =>
      setSelected((current) => toggledSelection({ selected: current, row })),
    clear: () => setSelected([]),
  };
}
