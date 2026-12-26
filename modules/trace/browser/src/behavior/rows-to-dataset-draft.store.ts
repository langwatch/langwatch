import { defineSlice } from "@langwatch/browser-host/global-store";
import type { DatasetRowValues } from "@langwatch/trace-client";

import type { HeldEntries } from "../model/dataset/row-values.ts";

/** What the member did with the rows handed to "Add to Dataset", and the dataset they are on. */
export type RowsToDatasetDraft = HeldEntries &
  Readonly<{ rows: readonly DatasetRowValues[]; datasetId: string }>;

interface RowsToDatasetDraftState {
  draft: RowsToDatasetDraft | null;
  hold: (draft: RowsToDatasetDraft) => void;
  moveTo: (datasetId: string) => void;
  clear: () => void;
}

/** Kept outside the drawer, which editing the columns or making a dataset takes away. */
export const useRowsToDatasetDraftStore = defineSlice<RowsToDatasetDraftState>({
  name: "trace:rows-to-dataset-draft",
  create: (set, get) => ({
    draft: null,
    hold: (draft) => set({ draft }),
    moveTo: (datasetId) => {
      const { draft } = get();
      if (draft) set({ draft: { ...draft, datasetId } });
    },
    clear: () => set({ draft: null }),
  }),
});
