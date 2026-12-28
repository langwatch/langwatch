import type {
  StoredErrorLeftoversPage,
  StoredErrorLeftoversQuery,
} from "@langwatch/evaluation-contract/stored-error-leftovers";

type StoredErrorKind = "evaluation" | "experiment" | "scenario";

export interface StoredErrorPeerState {
  /** What each owning module answers; a kind without an entry has nothing left. */
  pages: Map<StoredErrorKind, StoredErrorLeftoversPage>;
  asks: (StoredErrorLeftoversQuery & { kind: StoredErrorKind })[];
}

export const storedErrorPeerState = (): StoredErrorPeerState => ({ pages: new Map(), asks: [] });

/** The one operation evaluation, experiment and scenario each answer for their own rows. */
export const storedErrorPeer = ({
  state,
  kind,
}: {
  state: StoredErrorPeerState;
  kind: StoredErrorKind;
}) => ({
  listStoredErrorLeftovers: async (
    query: StoredErrorLeftoversQuery,
  ): Promise<StoredErrorLeftoversPage> => {
    state.asks.push({ kind, ...query });
    return state.pages.get(kind) ?? { projects: [], nextProjectId: null };
  },
});
