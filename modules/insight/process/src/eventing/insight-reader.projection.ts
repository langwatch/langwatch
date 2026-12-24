/**
 * One reader's own state on one insight, keyed `insightId:userId`: a personal insight's owner,
 * or each member reading a team insight (ADR-006, decisions 4 and 14).
 */

import type { StateProjectionDefinition, StateProjectionStore } from "@langwatch/eventing";
import {
  INSIGHT_EVENT_TYPES,
  INSIGHT_PROJECTION_VERSIONS,
  INSIGHT_READER_EVENT_TYPES,
  type InsightActedKind,
} from "@langwatch/insight-contract";

import { insightReaderKey } from "../rules/insight-reader-key.rules.ts";
import type { InsightProcessingEvent } from "./insight.events.ts";

export interface InsightReaderState {
  /** Epoch milliseconds, each null until the reader did it. */
  readonly seenAt: number | null;
  readonly archivedAt: number | null;
  readonly keptAt: number | null;
  /** Out of the reader's Inbox until then, epoch milliseconds; null when not postponed. */
  readonly postponedUntil: number | null;
  /** When they postponed it, so a team's reactions can tell which act came last. */
  readonly postponedAt: number | null;
  /** Their last press or comment: when, which kind, and the action a press named. */
  readonly actedAt: number | null;
  readonly actionKind: InsightActedKind | null;
  readonly actionId: string | null;
}

const INITIAL_INSIGHT_READER_STATE: InsightReaderState = {
  seenAt: null,
  archivedAt: null,
  keptAt: null,
  postponedUntil: null,
  postponedAt: null,
  actedAt: null,
  actionKind: null,
  actionId: null,
};

export function applyInsightReaderEvent(
  state: InsightReaderState,
  event: InsightProcessingEvent,
): InsightReaderState {
  switch (event.type) {
    case INSIGHT_EVENT_TYPES.SEEN:
      return { ...state, seenAt: state.seenAt ?? event.occurredAt };
    case INSIGHT_EVENT_TYPES.ARCHIVED:
      return { ...state, archivedAt: event.occurredAt };
    case INSIGHT_EVENT_TYPES.KEPT:
      // Keeping an insight takes it out of Archived and Postponed as well as out of Stale.
      return {
        ...state,
        keptAt: event.occurredAt,
        archivedAt: null,
        postponedUntil: null,
        postponedAt: null,
      };
    case INSIGHT_EVENT_TYPES.POSTPONED:
      return { ...state, postponedUntil: event.data.until, postponedAt: event.occurredAt };
    case INSIGHT_EVENT_TYPES.ACTED:
      return {
        ...state,
        actedAt: event.occurredAt,
        actionKind: event.data.kind,
        actionId: event.data.actionId,
      };
    default:
      return state;
  }
}

export function createInsightReaderProjection(deps: {
  store: StateProjectionStore<InsightReaderState>;
}): StateProjectionDefinition<InsightReaderState, InsightProcessingEvent> {
  return {
    name: "insightReader",
    version: INSIGHT_PROJECTION_VERSIONS.READER,
    eventTypes: [...INSIGHT_READER_EVENT_TYPES, INSIGHT_EVENT_TYPES.ACTED],
    init: () => INITIAL_INSIGHT_READER_STATE,
    apply: applyInsightReaderEvent,
    store: deps.store,
    key: (event) =>
      event.type === INSIGHT_EVENT_TYPES.FILED || event.type === INSIGHT_EVENT_TYPES.RENEWED
        ? event.aggregateId
        : insightReaderKey({ insightId: event.data.insightId, userId: event.data.userId }),
  };
}
