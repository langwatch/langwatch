import { useState } from "react";

import { isFull, toggledSelection } from "../../model/experiments/experiment-compare-selection.ts";
import type { ExperimentListRow } from "../../model/experiments/experiment-list-row.ts";

/**
 * The experiments ticked for a comparison, kept per project: a page that stays mounted across a
 * project switch never reads one project's picks with another's id. Whole rows are kept, so a
 * pick survives a search or another page that no longer lists it.
 */
export function useExperimentSelection({ projectId }: { projectId: string }) {
  const [picks, setPicks] = useState<Record<string, ExperimentListRow[]>>({});
  const selected = picks[projectId] ?? NO_PICKS;
  const change = (next: (current: ExperimentListRow[]) => ExperimentListRow[]) =>
    setPicks((all) => ({ ...all, [projectId]: next(all[projectId] ?? NO_PICKS) }));
  return {
    selected,
    full: isFull(selected),
    has: (id: string) => selected.some((entry) => entry.id === id),
    toggle: (row: ExperimentListRow) =>
      change((current) => toggledSelection({ selected: current, row })),
    drop: (id: string) => change((current) => current.filter((entry) => entry.id !== id)),
    clear: () => change(() => NO_PICKS),
  };
}

const NO_PICKS: ExperimentListRow[] = [];
