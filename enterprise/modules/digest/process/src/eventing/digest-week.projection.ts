// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/** The two weekly folds, Postgres-held (`.withPostgresProjection`), keyed by aggregate. */
import type { StateProjectionDefinition, StateProjectionStore } from "@langwatch/eventing";

import {
  addOutcome,
  countCapped,
  emptyProjectWeek,
  emptyUserWeek,
  MAX_EVALUATORS,
  MAX_REPOSITORIES,
  MAX_SERIES,
  MAX_SESSIONS,
  type ProjectWeekState,
  type UserWeekState,
} from "../rules/digest-week.rules.ts";
import {
  DIGEST_ACTIVITY_COALESCE_MAX_BATCH,
  DIGEST_EVENT_VERSION,
  type DigestEvent,
  PROJECT_ACTIVITY_RECORDED_EVENT_TYPE,
  type ProjectActivity,
  type ProjectFact,
  USER_ACTIVITY_RECORDED_EVENT_TYPE,
  type UserActivity,
} from "./digest-activity.events.ts";

type FactOf<Kind extends ProjectFact["kind"]> = Extract<ProjectFact, { kind: Kind }>;

export function applyProjectActivity({
  state,
  activity,
}: {
  state: ProjectWeekState;
  activity: ProjectActivity;
}): ProjectWeekState {
  const next: ProjectWeekState = {
    ...state,
    projectId: activity.projectId,
    organizationId: activity.organizationId,
    isoWeek: activity.isoWeek,
  };
  const fact = activity.fact;
  switch (fact.kind) {
    case "evaluation":
      return applyEvaluation({ state: next, fact });
    case "scenario":
      return applyScenario({ state: next, fact });
    case "span":
      // Retired: a span fact queued before spans stopped being folded counts nothing.
      return next;
  }
}

function applyEvaluation({
  state,
  fact,
}: {
  state: ProjectWeekState;
  fact: FactOf<"evaluation">;
}): ProjectWeekState {
  const evaluator = fact.evaluatorType ?? "custom";
  // Own keys only: an evaluator named `constructor` must not read the prototype's.
  const known = Object.hasOwn(state.evaluators, evaluator)
    ? state.evaluators[evaluator]
    : undefined;
  if (known === undefined && Object.keys(state.evaluators).length >= MAX_EVALUATORS) {
    return state;
  }
  return {
    ...state,
    evaluators: {
      ...state.evaluators,
      [evaluator]: addOutcome({
        counts: known ?? { runs: 0, passed: 0, failed: 0 },
        outcome: fact.outcome,
      }),
    },
  };
}

function applyScenario({
  state,
  fact,
}: {
  state: ProjectWeekState;
  fact: FactOf<"scenario">;
}): ProjectWeekState {
  return { ...state, scenarios: addOutcome({ counts: state.scenarios, outcome: fact.outcome }) };
}

export function applyUserActivity({
  state,
  activity,
}: {
  state: UserWeekState;
  activity: UserActivity;
}): UserWeekState {
  const seen = state.sessions.includes(activity.sessionId);
  const room = state.sessions.length < MAX_SESSIONS;
  const series = activity.series;
  const seriesFits =
    series !== null &&
    (Object.hasOwn(state.series, series.seriesId) || Object.keys(state.series).length < MAX_SERIES);
  return {
    userId: activity.userId,
    organizationId: activity.organizationId,
    isoWeek: activity.isoWeek,
    sessions: seen || !room ? state.sessions : [...state.sessions, activity.sessionId],
    // A flag, not a count: past the cap no id is kept, so a repeat fact looks like a new session.
    sessionOverflow: !seen && !room ? 1 : state.sessionOverflow,
    series:
      series && seriesFits
        ? {
            ...state.series,
            [series.seriesId]: { metric: series.metric, type: series.type, value: series.value },
          }
        : state.series,
    // Counted, never summed: the fold cannot tell a delta point from a cumulative reading, and
    // re-adding a cumulative reading would over-count. The email reads the totals as floors.
    seriesOverflow: state.seriesOverflow + (series !== null && !seriesFits ? 1 : 0),
    ...applyRepository({ state, sessionId: activity.sessionId, repository: activity.repository }),
  };
}

/**
 * Counts a session's repository once, on the first fact that names one: a metric fact carries
 * none, so it may well land before the coding-agent span that does. Only a session whose binding
 * is kept counts, so the busiest repository never rests on a per-fact count past the cap.
 */
function applyRepository({
  state,
  sessionId,
  repository,
}: {
  state: UserWeekState;
  sessionId: string;
  repository: string | null;
}): Pick<UserWeekState, "repositories" | "sessionRepositories"> {
  const { repositories, sessionRepositories } = state;
  if (!repository || Object.hasOwn(sessionRepositories, sessionId)) {
    return { repositories, sessionRepositories };
  }
  // Past the cap no binding is kept, and an unbound session cannot be told from a repeat.
  if (Object.keys(sessionRepositories).length >= MAX_SESSIONS) {
    return { repositories, sessionRepositories };
  }
  return {
    repositories: countCapped({ counts: repositories, key: repository, cap: MAX_REPOSITORIES }),
    sessionRepositories: { ...sessionRepositories, [sessionId]: repository },
  };
}

export function projectWeekProjection({
  store,
}: {
  store: StateProjectionStore<ProjectWeekState>;
}): StateProjectionDefinition<ProjectWeekState, DigestEvent> {
  return {
    name: "digestProjectWeek",
    version: DIGEST_EVENT_VERSION,
    eventTypes: [PROJECT_ACTIVITY_RECORDED_EVENT_TYPE],
    init: emptyProjectWeek,
    apply: (state, event) =>
      event.type === PROJECT_ACTIVITY_RECORDED_EVENT_TYPE
        ? applyProjectActivity({ state, activity: event.data })
        : state,
    store,
    options: { coalesceMaxBatch: DIGEST_ACTIVITY_COALESCE_MAX_BATCH },
  };
}

export function userWeekProjection({
  store,
}: {
  store: StateProjectionStore<UserWeekState>;
}): StateProjectionDefinition<UserWeekState, DigestEvent> {
  return {
    name: "digestUserWeek",
    version: DIGEST_EVENT_VERSION,
    eventTypes: [USER_ACTIVITY_RECORDED_EVENT_TYPE],
    init: emptyUserWeek,
    apply: (state, event) =>
      event.type === USER_ACTIVITY_RECORDED_EVENT_TYPE
        ? applyUserActivity({ state, activity: event.data })
        : state,
    store,
    options: { coalesceMaxBatch: DIGEST_ACTIVITY_COALESCE_MAX_BATCH },
  };
}
