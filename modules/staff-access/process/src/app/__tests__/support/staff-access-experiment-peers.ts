import type {
  ExperimentApi,
  ExperimentKind,
  ExperimentRunSizes,
} from "@langwatch/experiment-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

export type ExperimentPeerState = {
  kinds: ExperimentKind[];
  /** Run sizes by experiment id; an experiment without an entry has never run. */
  sizes: Map<string, Partial<ExperimentRunSizes>>;
  kindAsks: { projectId: string }[];
  sizeAsks: { projectId: string; experimentIds: readonly string[] }[];
};

export function experimentPeerState(): ExperimentPeerState {
  return { kinds: [], sizes: new Map(), kindAsks: [], sizeAsks: [] };
}

/** Experiment as staff access sees it: the kinds and sizes the state holds, and what was asked. */
export function experimentPeer(state: ExperimentPeerState): ExperimentApi {
  return createApiFixture<ExperimentApi>({
    findKinds: async (input) => {
      state.kindAsks.push(input);
      return state.kinds;
    },
    findRunSizes: async (input) => {
      state.sizeAsks.push(input);
      return input.experimentIds.map((experimentId) => ({
        experimentId,
        runs: 0,
        measuredRuns: 0,
        unfinishedRuns: 0,
        running: false,
        lastRunAt: null,
        rowsPerRunP95: 0,
        rowsPerRunMax: 0,
        targets: 0,
        evaluators: 0,
        metadataKeys: 0,
        biggestCellBytes: 0,
        ...state.sizes.get(experimentId),
      }));
    },
  });
}
