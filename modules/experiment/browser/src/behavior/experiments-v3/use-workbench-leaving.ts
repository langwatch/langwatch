import { defineSlice } from "@langwatch/browser-host/global-store";

import type { DatasetWrites } from "./send-left-dataset-changes.ts";

type WorkbenchLeaving = {
  /** Loads taken into the editor so far: an answer to a save pinned before a load is not for it. */
  loads: number;
  /** The dataset client's writes, handed over by the screen that holds the dataset hooks. */
  writes: DatasetWrites | undefined;
  /** Saved datasets with writes on their way after leaving: their rows are not read meanwhile. */
  held: Record<string, number>;
  countLoad: () => void;
  registerWrites: (writes: DatasetWrites) => void;
  hold: (datasetIds: string[], on: boolean) => void;
};

/**
 * What the editor remembers about leaving an experiment. Never saved with the workbench, never
 * undoable, and kept out of the evaluations store so no snapshot or history carries it.
 */
export const useWorkbenchLeaving = defineSlice<WorkbenchLeaving>({
  name: "experiment:workbench-leaving",
  create: (set) => ({
    loads: 0,
    writes: undefined,
    held: {},
    countLoad: () => set((state) => ({ loads: state.loads + 1 })),
    registerWrites: (writes) => set({ writes }),
    hold: (datasetIds, on) =>
      set((state) => {
        const held = { ...state.held };
        for (const id of datasetIds) {
          const count = (held[id] ?? 0) + (on ? 1 : -1);
          if (count > 0) held[id] = count;
          else delete held[id];
        }
        return { held };
      }),
  }),
});
