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
  totals: Map<string, Omit<ExperimentRunTotals, "experimentId" | "lastRunAtAsOf">>;
  /** The run before the last one, by experiment id, for a listing read as of then. */
  runsBefore: Map<string, number>;
  sizes: Map<string, Omit<ExperimentRunSizes, "experimentId">>;
  kindAsks: { projectId: string; slug?: string }[];
  totalAsks: { experimentIds: readonly string[]; asOfMs: number; deadlineAtMs: number }[];
  /** Counting more experiments than this at once passes the store's limit. */
  countedAtMost: number;
  /** Experiments whose runs are too many to count. */
  uncountable: Set<string>;
  sizeAsks: { projectId: string; experimentIds: readonly string[]; deadlineAtMs: number }[];
};

export function experimentPeerState(): ExperimentPeerState {
  return {
    kinds: [],
    totals: new Map(),
    runsBefore: new Map(),
    sizes: new Map(),
    kindAsks: [],
    totalAsks: [],
    countedAtMost: Number.POSITIVE_INFINITY,
    uncountable: new Set(),
    sizeAsks: [],
  };
}

/** Experiment as staff access sees it: the kinds and sizes the state holds, and what was asked. */
export function experimentPeer(
  state: ExperimentPeerState,
  storedErrors: Pick<ExperimentApi, "listStoredErrorLeftovers">,
): ExperimentApi {
  return createApiFixture<ExperimentApi>({
    ...storedErrors,
    findKinds: async (input) => {
      state.kindAsks.push(input);
      return state.kinds
        .filter((kind) => input.slug === undefined || kind.slug === input.slug)
        .map(({ id, type }) => ({ id, type }));
    },
    readRunTotals: async (input) => {
      state.totalAsks.push(input);
      const ids = input.experimentIds;
      const isTooMany = ids.length > state.countedAtMost;
      if (isTooMany || ids.some((id) => state.uncountable.has(id))) return { capped: true };
      const totals = ids.flatMap((experimentId) => {
        const found = state.totals.get(experimentId);
        if (!found) return [];
        const before = state.runsBefore.get(experimentId) ?? 0;
        return [
          {
            experimentId,
            ...found,
            lastRunAtAsOf: found.lastRunAt > input.asOfMs ? before : found.lastRunAt,
          },
        ];
      });
      return { capped: false, totals };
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
