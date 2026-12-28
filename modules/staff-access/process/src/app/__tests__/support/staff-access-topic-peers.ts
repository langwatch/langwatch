import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TopicApi, TopicDefaultEvaluation, TopicHealth } from "@langwatch/topic-contract";

export type TopicPeerState = {
  /** Each project's health by id; a project without an entry stores nothing. */
  health: Map<string, Omit<TopicHealth, "projectId">>;
  /** The project ids of every health read, as topic was asked. */
  asks: string[][];
  /** When each project's daily clustering last ran, epoch milliseconds. */
  lastRunAt: Map<string, number>;
  /** Projects whose topics come from an online evaluation instead of the daily clustering. */
  defaultEvaluations: TopicDefaultEvaluation[];
};

export function topicPeerState(): TopicPeerState {
  return { health: new Map(), asks: [], lastRunAt: new Map(), defaultEvaluations: [] };
}

const EMPTY = {
  topics: 0,
  subtopics: 0,
  windowStartMs: 0,
  windowEndMs: 0,
  labels: { resolved: 0, dangling: 0, empty: 0, unlabelled: 0 },
  weeks: [],
  lastRunAt: null,
  lastRunOutcome: null,
  lastRunMode: null,
  lastRunErrorCode: null,
  isRunInProgress: false,
} satisfies Omit<TopicHealth, "projectId">;

/** Topic as staff access sees it: the health the state holds, and which projects were asked. */
export function topicPeer(state: TopicPeerState): TopicApi {
  return createApiFixture<TopicApi>({
    findHealth: async ({ projectIds }) => {
      state.asks.push([...projectIds]);
      return projectIds.map((projectId) => ({
        projectId,
        ...(state.health.get(projectId) ?? EMPTY),
      }));
    },
    getClusteringStatus: async ({ projectId }) =>
      ({ lastRunAt: state.lastRunAt.get(projectId) ?? null }) as never,
    findDefaultEvaluations: async ({ projectId }) =>
      state.defaultEvaluations.filter((evaluation) => evaluation.projectId === projectId),
  });
}
