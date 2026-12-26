/**
 * The record of one insight and whose it is, folded onto its row: as it was filed, then as
 * each later run renewed it. The owner's acts ride the same stream and are folded by
 * `insight-reader.projection.ts`, never here.
 */

import type { StateProjectionDefinition, StateProjectionStore } from "@langwatch/eventing";
import {
  INSIGHT_EVENT_TYPES,
  INSIGHT_PROJECTION_VERSIONS,
  type InsightAction,
  type InsightAudience,
  type InsightBoard,
  type InsightDraft,
  type InsightFiledVia,
  type InsightReplay,
  type InsightSource,
  type InsightTone,
  type InsightTurnSource,
} from "@langwatch/insight-contract";

import type {
  InsightFiledEvent,
  InsightProcessingEvent,
  InsightRenewedEvent,
} from "./insight.events.ts";

export interface InsightState {
  readonly title: string;
  readonly body: string;
  readonly tone: InsightTone;
  readonly topic: string | null;
  readonly validDays: number;
  readonly lwql: string | null;
  readonly replay: InsightReplay | null;
  readonly source: InsightSource | null;
  readonly board: InsightBoard | null;
  readonly filedVia: InsightFiledVia;
  /** "team": every reader of the project reads it, and it has no owner (ADR-006, decision 11). */
  readonly audience: InsightAudience;
  /** The one person who reads it; null on a team insight, or when the event names nobody. */
  readonly ownerUserId: string | null;
  readonly filedByUserId: string | null;
  /** The key a daily run matches a repeated finding by; null when no run filed it. */
  readonly findingKey: string | null;
  /** What the card offers, the primary one first; empty when the run proposed none. */
  readonly actions: InsightAction[];
  readonly draft: InsightDraft | null;
  /** The source of the turn that filed it; a renewal never changes it. */
  readonly turnSource: InsightTurnSource | null;
  /** Epoch milliseconds. */
  readonly filedAt: number;
  readonly renewedAt: number | null;
}

const INITIAL_INSIGHT_STATE: InsightState = {
  title: "",
  body: "",
  tone: "watch",
  topic: null,
  validDays: 1,
  lwql: null,
  replay: null,
  source: null,
  board: null,
  filedVia: "chat",
  audience: "person",
  ownerUserId: null,
  filedByUserId: null,
  findingKey: null,
  actions: [],
  draft: null,
  turnSource: null,
  filedAt: 0,
  renewedAt: null,
};

function applyFiled(state: InsightState, event: InsightFiledEvent): InsightState {
  const { insightId: _insightId, ownerUserId, ...filed } = event.data;
  return {
    ...state,
    ...filed,
    // A team insight is nobody's. An event stored before owners existed names none: its filer's.
    ownerUserId: filed.audience === "team" ? null : (ownerUserId ?? filed.filedByUserId),
    filedAt: event.occurredAt,
  };
}

function applyRenewed(state: InsightState, event: InsightRenewedEvent): InsightState {
  // A renewal older than the one the row holds is a late repeat of an earlier run's.
  if (state.renewedAt !== null && event.occurredAt < state.renewedAt) return state;
  const { insightId: _insightId, tone, actions, draft, ...renewed } = event.data;
  // A renewal stored before actions existed reads null: the card keeps its actions and draft.
  const card = actions === null ? {} : { actions, draft };
  return { ...state, ...renewed, ...card, tone: tone ?? state.tone, renewedAt: event.occurredAt };
}

export function applyInsightEvent(
  state: InsightState,
  event: InsightProcessingEvent,
): InsightState {
  switch (event.type) {
    case INSIGHT_EVENT_TYPES.FILED:
      return applyFiled(state, event);
    case INSIGHT_EVENT_TYPES.RENEWED:
      return applyRenewed(state, event);
    default:
      return state;
  }
}

export function createInsightProjection(deps: {
  store: StateProjectionStore<InsightState>;
}): StateProjectionDefinition<InsightState, InsightProcessingEvent> {
  return {
    name: "insight",
    version: INSIGHT_PROJECTION_VERSIONS.INSIGHT,
    eventTypes: [INSIGHT_EVENT_TYPES.FILED, INSIGHT_EVENT_TYPES.RENEWED],
    init: () => INITIAL_INSIGHT_STATE,
    apply: applyInsightEvent,
    store: deps.store,
    key: (event) => event.aggregateId,
  };
}
