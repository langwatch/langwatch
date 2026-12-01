import type {
  ExperimentApi,
  ExperimentKind,
  ExperimentRunSizes,
  ExperimentRunTotals,
} from "@langwatch/experiment-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

export type ExperimentPeerState = {
  kinds: (ExperimentKind & { slug?: string })[];
  /** Run totals and sizes by experiment id; an experiment without an entry has never run. */
  totals: Map<string, Omit<ExperimentRunTotals, "experimentId">>;
  sizes: Map<string, Omit<ExperimentRunSizes, "experimentId">>;
  kindAsks: { projectId: string; slug?: string }[];
  totalAsks: { experimentIds?: readonly string[]; deadlineAtMs: number }[];
  sizeAsks: { projectId: string; experimentIds: readonly string[]; deadlineAtMs: number }[];
};

export function experimentPeerState(): ExperimentPeerState {
  return {
    kinds: [],
    totals: new Map(),
    sizes: new Map(),
    kindAsks: [],
    totalAsks: [],
    sizeAsks: [],
  };
}

/** Experiment as staff access sees it: the kinds and sizes the state holds, and what was asked. */
export function experimentPeer(state: ExperimentPeerState): ExperimentApi {
  return createApiFixture<ExperimentApi>({
    findKinds: async (input) => {
      state.kindAsks.push(input);
      return state.kinds
        .filter((kind) => input.slug === undefined || kind.slug === input.slug)
        .map(({ id, type }) => ({ id, type }));
    },
    findRunTotals: async (input) => {
      state.totalAsks.push(input);
      const ids = input.experimentIds ?? [...state.totals.keys()];
      return ids.flatMap((experimentId) => {
        const totals = state.totals.get(experimentId);
        return totals ? [{ experimentId, ...totals }] : [];
      });
    },
    findRunSizes: async (input) => {
      state.sizeAsks.push(input);
      return input.experimentIds.map((experimentId) => ({
        experimentId,
        runs: [],
        capped: false,
        ...state.sizes.get(experimentId),
      }));
    },
  });
}
