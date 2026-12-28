/**
 * @vitest-environment node
 * A filed event as the first release stored it, read and folded by today's schema, whose
 * insight a filed event makes it, and what a later run's renewal changes on it.
 * @see modules/insight/specs/insight-inbox.feature
 * @see modules/insight/specs/insight-daily-run.feature
 * @see modules/insight/specs/insight-feed-card-actions.feature
 * @see modules/insight/specs/insight-team-feed.feature
 */

import { createTenantId } from "@langwatch/eventing";
import {
  INSIGHT_AGGREGATE_TYPE,
  INSIGHT_EVENT_TYPES,
  INSIGHT_EVENT_VERSIONS,
} from "@langwatch/insight-contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { InsightMemoryStore } from "../../repositories/memory/insight-memory.store.ts";
import { MemoryInsightProjectionRepository } from "../../repositories/memory/memory.insight-projection.repository.ts";
import { MemoryInsightReaderProjectionRepository } from "../../repositories/memory/memory.insight-reader-projection.repository.ts";
import { MemoryInsightRepository } from "../../repositories/memory/memory.insight.repository.ts";
import { insightReaderKey } from "../../rules/insight-reader-key.rules.ts";
import {
  applyInsightReaderEvent,
  createInsightReaderProjection,
} from "../insight-reader.projection.ts";
import {
  INSIGHT_EVENT_SCHEMAS,
  InsightFiledEventSchema,
  InsightRenewedEventSchema,
} from "../insight.events.ts";
import { applyInsightEvent, createInsightProjection } from "../insight.projection.ts";

const FILED_AT = Date.UTC(2026, 9, 9, 7);
const DAY_MS = 86_400_000;
const PROJECTION = createInsightProjection({
  store: MemoryInsightProjectionRepository.create({ rows: InsightMemoryStore.create() }),
});
const INITIAL = PROJECTION.init();
const STORED_EVENT = z.discriminatedUnion("type", INSIGHT_EVENT_SCHEMAS);

/** The whole stored event of the first release: no `board`, `filedVia`, `replay` or owner. */
const STORED_BEFORE_POINTERS = {
  id: "event-1",
  aggregateId: "insight-1",
  aggregateType: INSIGHT_AGGREGATE_TYPE,
  tenantId: "project-1",
  createdAt: FILED_AT,
  occurredAt: FILED_AT,
  type: INSIGHT_EVENT_TYPES.FILED,
  version: INSIGHT_EVENT_VERSIONS.FILED,
  data: {
    insightId: "insight-1",
    title: "Checkout errors doubled",
    body: "Checkout errors doubled overnight.",
    tone: "bad",
    topic: null,
    validDays: 7,
    lwql: "SELECT count() FROM traces",
    source: { conversationId: "conversation-1", messageId: "message-1" },
    filedByUserId: "user-filer",
  },
};

describe("given a filed event stored without a board, a kind or a window", () => {
  describe("when the event is folded", () => {
    /** @scenario "An insight filed before pointers existed still reads" */
    it("gives an insight with no pointer and no window, filed from a chat", () => {
      const state = applyInsightEvent(
        INITIAL,
        InsightFiledEventSchema.parse(STORED_BEFORE_POINTERS),
      );

      expect(state).toEqual({
        title: "Checkout errors doubled",
        body: "Checkout errors doubled overnight.",
        tone: "bad",
        topic: null,
        validDays: 7,
        lwql: "SELECT count() FROM traces",
        replay: null,
        source: { conversationId: "conversation-1", messageId: "message-1" },
        board: null,
        filedVia: "chat",
        audience: "person",
        ownerUserId: "user-filer",
        filedByUserId: "user-filer",
        findingKey: null,
        actions: [],
        draft: null,
        turnSource: null,
        filedAt: FILED_AT,
        renewedAt: null,
      });
    });

    /** @scenario "An insight filed before actions existed reads as having none" */
    it("gives an insight with no action and no draft", () => {
      const stored = InsightFiledEventSchema.parse(STORED_BEFORE_POINTERS);

      expect(applyInsightEvent(INITIAL, stored)).toMatchObject({ actions: [], draft: null });
    });

    /** @scenario "An insight filed before keys existed still folds" */
    it("gives an insight that holds no key", () => {
      const stored = InsightFiledEventSchema.parse(STORED_BEFORE_POINTERS);

      expect(stored.data.findingKey).toBeNull();
      expect(applyInsightEvent(INITIAL, stored).findingKey).toBeNull();
    });

    /** @scenario "An insight filed before owners existed belongs to whoever filed it" */
    it("gives the insight to the person who filed it", () => {
      const stored = InsightFiledEventSchema.parse(STORED_BEFORE_POINTERS);

      expect(stored.data.ownerUserId).toBeNull();
      expect(applyInsightEvent(INITIAL, stored).ownerUserId).toBe("user-filer");
    });
  });
});

describe("given a filed event that names an owner", () => {
  describe("when the event is folded", () => {
    it("gives the insight to the named owner, whoever filed it", () => {
      const filedForAnother = InsightFiledEventSchema.parse({
        ...STORED_BEFORE_POINTERS,
        data: { ...STORED_BEFORE_POINTERS.data, ownerUserId: "user-owner" },
      });
      const filedByRun = InsightFiledEventSchema.parse({
        ...STORED_BEFORE_POINTERS,
        data: {
          ...STORED_BEFORE_POINTERS.data,
          filedVia: "run",
          ownerUserId: "user-owner",
          filedByUserId: null,
        },
      });

      expect(applyInsightEvent(INITIAL, filedForAnother).ownerUserId).toBe("user-owner");
      expect(applyInsightEvent(INITIAL, filedByRun)).toMatchObject({
        ownerUserId: "user-owner",
        filedByUserId: null,
        filedVia: "run",
      });
    });
  });
});

describe("given an insight a run filed with a key and a query", () => {
  const WINDOW = { granularitySeconds: 3_600, period: null, parameters: {} };
  const filedByRun = InsightFiledEventSchema.parse({
    ...STORED_BEFORE_POINTERS,
    data: {
      ...STORED_BEFORE_POINTERS.data,
      replay: { start: FILED_AT - DAY_MS, end: FILED_AT, ...WINDOW },
      board: { id: "dashboard-1", name: "Checkout health", widget: null },
      filedVia: "run",
      ownerUserId: "user-owner",
      filedByUserId: null,
      findingKey: "checkout-errors-doubled",
    },
  });

  /** A renewal of that insight by the run of `days` days later, stored before tones renewed. */
  const renewedAfter = (days: number, body = "Checkout errors are still twice the usual.") =>
    InsightRenewedEventSchema.parse({
      ...STORED_BEFORE_POINTERS,
      id: `event-renewed-${days}`,
      createdAt: FILED_AT + days * DAY_MS,
      occurredAt: FILED_AT + days * DAY_MS,
      type: INSIGHT_EVENT_TYPES.RENEWED,
      version: INSIGHT_EVENT_VERSIONS.RENEWED,
      data: {
        insightId: "insight-1",
        body,
        validDays: 3,
        replay: { start: FILED_AT + (days - 1) * DAY_MS, end: FILED_AT + days * DAY_MS, ...WINDOW },
        source: { conversationId: `conversation-${days}`, messageId: `message-${days}` },
      },
    });

  const filed = applyInsightEvent(INITIAL, filedByRun);

  describe("when a later run renews it", () => {
    /** @scenario "A renewed insight keeps its id and reads as seen again" */
    it("is the same insight with the renewal's words, tone, validity, window and source", () => {
      const stored = renewedAfter(1);
      const renewal = { ...stored, data: { ...stored.data, tone: "good" as const } };

      expect(PROJECTION.eventTypes).toContain(INSIGHT_EVENT_TYPES.RENEWED);
      expect(PROJECTION.key?.(renewal)).toBe("insight-1");
      expect(applyInsightEvent(filed, renewal)).toEqual({
        ...filed,
        body: "Checkout errors are still twice the usual.",
        tone: "good",
        validDays: 3,
        replay: { start: FILED_AT, end: FILED_AT + DAY_MS, ...WINDOW },
        source: { conversationId: "conversation-1", messageId: "message-1" },
        renewedAt: FILED_AT + DAY_MS,
      });
    });

    /** @scenario "A renewal stored before tones were renewed keeps the insight's tone" */
    it("keeps the tone the insight was filed with", () => {
      const renewal = renewedAfter(1);

      expect(renewal.data.tone).toBeNull();
      expect(applyInsightEvent(filed, renewal).tone).toBe("bad");
    });

    /** @scenario "Renewal changes nothing the person did with the insight" */
    it("leaves a reader's seen, done and kept state as it was", () => {
      const reader = {
        seenAt: FILED_AT + 1,
        archivedAt: null,
        keptAt: FILED_AT + 2,
        postponedUntil: null,
        postponedAt: null,
        actedAt: null,
        actionKind: null,
        actionId: null,
      };

      expect(applyInsightReaderEvent(reader, renewedAfter(1))).toBe(reader);
    });
  });

  describe("when a renewal stamped before the one on the row is folded", () => {
    /** @scenario "A late repeat of an older renewal changes nothing" */
    it("keeps the row as the later renewal left it, and takes the same renewal twice", () => {
      const renewed = applyInsightEvent(filed, renewedAfter(2));

      expect(applyInsightEvent(renewed, renewedAfter(1, "An older run's words."))).toBe(renewed);
      expect(applyInsightEvent(renewed, renewedAfter(2))).toEqual(renewed);
    });
  });
});

describe("given an insight a run filed with an action", () => {
  const FIX_IT = { id: "a_0123456789", label: "Fix it", prompt: "Open a fix for checkout." };
  const NOT_NEEDED = { id: "a_abcdefabcd", label: "Not needed", prompt: "" };
  const ROLL_BACK = { id: "a_fedcba9876", label: "Roll back", prompt: "Roll back the release." };
  const DRAFT = { body: "We rolled back the release.", header: "Status update" };

  const filed = applyInsightEvent(
    INITIAL,
    InsightFiledEventSchema.parse({
      ...STORED_BEFORE_POINTERS,
      data: { ...STORED_BEFORE_POINTERS.data, filedVia: "run", actions: [FIX_IT, NOT_NEEDED] },
    }),
  );

  /** A renewal a day later; `card` is what the run proposed, absent on one stored before. */
  const renewal = (card: Record<string, unknown> = {}) =>
    InsightRenewedEventSchema.parse({
      ...STORED_BEFORE_POINTERS,
      id: "event-renewed",
      createdAt: FILED_AT + DAY_MS,
      occurredAt: FILED_AT + DAY_MS,
      type: INSIGHT_EVENT_TYPES.RENEWED,
      version: INSIGHT_EVENT_VERSIONS.RENEWED,
      data: {
        insightId: "insight-1",
        body: "Checkout errors are still twice the usual.",
        validDays: 3,
        replay: null,
        source: { conversationId: "conversation-2", messageId: "message-2" },
        ...card,
      },
    });

  it("holds the actions in the order the run proposed them, and no draft", () => {
    expect(filed).toMatchObject({ actions: [FIX_IT, NOT_NEEDED], draft: null });
  });

  describe("when a later run renews it with other actions and a draft", () => {
    /** @scenario "A renewal replaces the actions and the draft" */
    it("holds the renewal's actions and draft only", () => {
      const renewed = applyInsightEvent(filed, renewal({ actions: [ROLL_BACK], draft: DRAFT }));

      expect(renewed).toMatchObject({ actions: [ROLL_BACK], draft: DRAFT });
    });

    it("holds none when the renewal proposed none", () => {
      const withDraft = applyInsightEvent(filed, renewal({ actions: [ROLL_BACK], draft: DRAFT }));

      expect(applyInsightEvent(withDraft, renewal({ actions: [] }))).toMatchObject({
        actions: [],
        draft: null,
      });
    });
  });

  describe("when a renewal stored before actions existed is folded", () => {
    /** @scenario "A renewal stored before actions existed keeps them" */
    it("still holds the actions the insight was filed with", () => {
      const stored = renewal();

      expect(stored.data.actions).toBeNull();
      expect(applyInsightEvent(filed, stored)).toMatchObject({
        actions: [FIX_IT, NOT_NEEDED],
        draft: null,
        renewedAt: FILED_AT + DAY_MS,
      });
    });
  });
});

describe("given the owner's reader state on an insight", () => {
  const USER = "user-owner";
  const UNTIL = FILED_AT + 3 * DAY_MS;
  const READER = createInsightReaderProjection({
    store: MemoryInsightReaderProjectionRepository.create({ rows: InsightMemoryStore.create() }),
  });

  /** The owner's act on the insight at `at`, read by the pipeline's own event schemas. */
  const readerEvent = ({
    type,
    version,
    at,
    data = {},
  }: {
    type: string;
    version: string;
    at: number;
    data?: Record<string, unknown>;
  }) =>
    STORED_EVENT.parse({
      ...STORED_BEFORE_POINTERS,
      id: `event-${type}-${at}`,
      createdAt: at,
      occurredAt: at,
      type,
      version,
      data: { insightId: "insight-1", userId: USER, ...data },
    });
  const postponedAt = (at: number) =>
    readerEvent({
      type: INSIGHT_EVENT_TYPES.POSTPONED,
      version: INSIGHT_EVENT_VERSIONS.POSTPONED,
      at,
      data: { until: UNTIL },
    });

  describe("when the owner postpones it", () => {
    it("holds the date it comes back, keyed by the insight and the owner", () => {
      const postponed = postponedAt(FILED_AT + 1);

      expect(READER.eventTypes).toContain(INSIGHT_EVENT_TYPES.POSTPONED);
      expect(READER.key?.(postponed)).toBe(
        insightReaderKey({ insightId: "insight-1", userId: USER }),
      );
      expect(applyInsightReaderEvent(READER.init(), postponed)).toEqual({
        seenAt: null,
        archivedAt: null,
        keptAt: null,
        postponedUntil: UNTIL,
        postponedAt: FILED_AT + 1,
        actedAt: null,
        actionKind: null,
        actionId: null,
      });
    });
  });

  describe("when the owner keeps a postponed insight as still relevant", () => {
    /** @scenario "Still relevant brings a postponed insight back" */
    it("clears the postponement", () => {
      const postponed = applyInsightReaderEvent(READER.init(), postponedAt(FILED_AT + 1));

      const kept = applyInsightReaderEvent(
        postponed,
        readerEvent({
          type: INSIGHT_EVENT_TYPES.KEPT,
          version: INSIGHT_EVENT_VERSIONS.KEPT,
          at: FILED_AT + 2,
        }),
      );

      expect(kept).toMatchObject({
        keptAt: FILED_AT + 2,
        postponedUntil: null,
        postponedAt: null,
      });
    });
  });

  describe("when members press an action and send a comment", () => {
    const actedAt = ({ at, userId, data }: { at: number; userId: string; data: object }) =>
      readerEvent({
        type: INSIGHT_EVENT_TYPES.ACTED,
        version: INSIGHT_EVENT_VERSIONS.ACTED,
        at,
        data: { userId, clickId: `click-${at}`, ...data },
      });
    const press = actedAt({
      at: FILED_AT + 1,
      userId: "user-a",
      data: { actionId: "a_0123456789", kind: "action" },
    });

    it("records each member's last act under their own key", () => {
      const comment = actedAt({
        at: FILED_AT + 2,
        userId: "user-b",
        data: { actionId: null, kind: "comment" },
      });

      expect(READER.eventTypes).toContain(INSIGHT_EVENT_TYPES.ACTED);
      expect(READER.key?.(press)).toBe(
        insightReaderKey({ insightId: "insight-1", userId: "user-a" }),
      );
      expect(READER.key?.(comment)).toBe(
        insightReaderKey({ insightId: "insight-1", userId: "user-b" }),
      );
      expect(applyInsightReaderEvent(READER.init(), press)).toMatchObject({
        actedAt: FILED_AT + 1,
        actionKind: "action",
        actionId: "a_0123456789",
      });
      expect(applyInsightReaderEvent(READER.init(), comment)).toMatchObject({
        actedAt: FILED_AT + 2,
        actionKind: "comment",
        actionId: null,
      });
    });

    it("keeps the last act when the same member comments after pressing, and moves nothing else", () => {
      const seen = { ...READER.init(), seenAt: FILED_AT };
      const pressed = applyInsightReaderEvent(seen, press);
      const commented = applyInsightReaderEvent(
        pressed,
        actedAt({ at: FILED_AT + 3, userId: "user-a", data: { actionId: null, kind: "comment" } }),
      );

      expect(commented).toEqual({
        ...seen,
        actedAt: FILED_AT + 3,
        actionKind: "comment",
        actionId: null,
      });
    });
  });
});

describe("given a filed event stored before the team feed", () => {
  describe("when it is folded and read", () => {
    /** @scenario "An insight filed before the team feed stays personal" */
    it("is a personal insight that only its owner reads", async () => {
      const rows = InsightMemoryStore.create();
      const insights = createInsightProjection({
        store: MemoryInsightProjectionRepository.create({ rows }),
      });
      const stored = InsightFiledEventSchema.parse(STORED_BEFORE_POINTERS);
      const state = applyInsightEvent(insights.init(), stored);
      await insights.store.store(
        {
          state,
          cursor: { acceptedAt: FILED_AT, eventId: stored.id },
          occurredAt: FILED_AT,
          createdAt: FILED_AT,
          updatedAt: FILED_AT,
          version: insights.version,
        },
        { tenantId: createTenantId("project-1"), aggregateId: "insight-1", key: "insight-1" },
      );
      const reads = MemoryInsightRepository.create({ rows });
      const feeds = (userId: string) =>
        Promise.all([
          reads.findForReader({ projectId: "project-1", userId, limit: 500 }),
          reads.findTeamForReader({ projectId: "project-1", userId, limit: 500 }),
        ]);

      expect(state.audience).toBe("person");
      const [personal, team] = await feeds("user-filer");
      expect(personal.map((entry) => [entry.id, entry.audience])).toEqual([
        ["insight-1", "person"],
      ]);
      expect(team).toEqual([]);
      await expect(feeds("user-other")).resolves.toEqual([[], []]);
    });
  });
});

describe("given a team filing with a turn source", () => {
  const TURN_SOURCE = {
    kind: "evaluation_investigation" as const,
    ref: { monitorId: "m1", idempotencyKey: "k1" },
  };
  const teamFiling = InsightFiledEventSchema.parse({
    ...STORED_BEFORE_POINTERS,
    data: {
      ...STORED_BEFORE_POINTERS.data,
      filedVia: "run",
      audience: "team",
      ownerUserId: "user-owner",
      turnSource: TURN_SOURCE,
    },
  });

  describe("when it is folded", () => {
    it("is the project's insight, with no owner whoever the event names, and its source", () => {
      expect(applyInsightEvent(INITIAL, teamFiling)).toMatchObject({
        audience: "team",
        ownerUserId: null,
        filedByUserId: "user-filer",
        turnSource: TURN_SOURCE,
      });
    });
  });

  describe("when a later run renews it", () => {
    it("keeps its audience and its turn source", () => {
      const renewal = InsightRenewedEventSchema.parse({
        ...STORED_BEFORE_POINTERS,
        id: "event-renewed",
        createdAt: FILED_AT + DAY_MS,
        occurredAt: FILED_AT + DAY_MS,
        type: INSIGHT_EVENT_TYPES.RENEWED,
        version: INSIGHT_EVENT_VERSIONS.RENEWED,
        data: {
          insightId: "insight-1",
          body: "Checkout errors are still twice the usual.",
          validDays: 3,
          replay: null,
          source: { conversationId: "conversation-2", messageId: "message-2" },
        },
      });

      expect(applyInsightEvent(applyInsightEvent(INITIAL, teamFiling), renewal)).toMatchObject({
        audience: "team",
        ownerUserId: null,
        turnSource: TURN_SOURCE,
        renewedAt: FILED_AT + DAY_MS,
      });
    });
  });
});
