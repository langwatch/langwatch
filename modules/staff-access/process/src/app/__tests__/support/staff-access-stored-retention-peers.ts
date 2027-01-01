import type {
  DataRetentionApi,
  RetentionPolicy,
  StoredRetentionCount,
  StoredRetentionUnread,
} from "@langwatch/data-retention-contract";
import type { ProjectApi, ProjectIdPageInput } from "@langwatch/project-contract";

export interface StoredRetentionPeerState {
  /** Every project on the install, in id order. */
  projectIds: string[];
  /** Every retention rule on the install, whichever scope set it. */
  rules: RetentionPolicy[];
  counts: StoredRetentionCount[];
  unread: StoredRetentionUnread[];
  /** The projects each count was asked for. */
  asks: string[][];
  /** When each count had to answer by. */
  deadlinesAtMs: number[];
}

export const storedRetentionPeerState = (): StoredRetentionPeerState => ({
  projectIds: [],
  rules: [],
  counts: [],
  unread: [],
  asks: [],
  deadlinesAtMs: [],
});

export const storedRetentionPeer = (
  state: StoredRetentionPeerState,
): Pick<
  DataRetentionApi,
  "countStoredRetention" | "getPlatformDefaultRetentionDays" | "listOrganizationRules"
> => ({
  getPlatformDefaultRetentionDays: () => 49,
  listOrganizationRules: async ({ organizationId }) =>
    state.rules.filter((rule) => rule.organizationId === organizationId),
  countStoredRetention: async ({ projectIds, deadlineAtMs }) => {
    state.asks.push([...projectIds]);
    state.deadlinesAtMs.push(deadlineAtMs);
    return {
      counts: state.counts.filter((count) => projectIds.includes(count.projectId)),
      unread: state.unread,
    };
  },
});

export const projectIdPagePeer = (
  state: StoredRetentionPeerState,
): Pick<ProjectApi, "listAllIds"> => ({
  listAllIds: async ({ after, limit = state.projectIds.length }: ProjectIdPageInput = {}) => {
    const rest = state.projectIds.filter((id) => after === undefined || id > after);
    const ids = rest.slice(0, limit);
    return { ids, next: rest.length > limit ? (ids.at(-1) ?? null) : null };
  },
});
