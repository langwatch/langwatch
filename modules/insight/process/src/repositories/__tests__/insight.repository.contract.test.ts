/**
 * @vitest-environment node
 * Whose insights a read answers, stated once and run against both backends: the memory twin
 * always, and Postgres when a test database is named at `LANGWATCH_TEST_DATABASE_URL`.
 * @see modules/insight/specs/insight-inbox.feature
 * @see modules/insight/specs/insight-feed-card-actions.feature
 * @see modules/insight/specs/insight-team-feed.feature
 */

import { randomUUID } from "node:crypto";

import { createTenantId, type StoredProjection } from "@langwatch/eventing";
import {
  INSIGHT_AGGREGATE_TYPE,
  INSIGHT_EVENT_TYPES,
  INSIGHT_EVENT_VERSIONS,
  InsightNotFoundError,
} from "@langwatch/insight-contract";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createTestLogger } from "@langwatch/test-harness";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  applyInsightReaderEvent,
  createInsightReaderProjection,
  type InsightReaderState,
} from "../../eventing/insight-reader.projection.ts";
import { INSIGHT_EVENT_SCHEMAS } from "../../eventing/insight.events.ts";
import type { InsightState } from "../../eventing/insight.projection.ts";
import { insightReaderKey } from "../../rules/insight-reader-key.rules.ts";
import type { InsightRepositories } from "../insight.repositories.ts";
import { MemoryInsightRepositories } from "../memory/memory.insight.repositories.ts";
import { PostgresInsightRepositories } from "../prisma/prisma.insight.repositories.ts";

/** One backend under test: its repositories, and the two project ids the cases read against. */
type Backend = Readonly<{
  repositories: () => InsightRepositories;
  projectId: () => string;
  otherProjectId: () => string;
}>;

const OWNER = "user-owner";
const OTHER = "user-other";
const NOT_ON_TEAM = "user-c";
const STORED_EVENT = z.discriminatedUnion("type", INSIGHT_EVENT_SCHEMAS);
const NO_READER_STATE = createInsightReaderProjection({
  store: MemoryInsightRepositories.create().insightReaderProjection,
}).init();
const TURN_SOURCE = {
  kind: "evaluation_investigation" as const,
  ref: { monitorId: "m1", idempotencyKey: "k1" },
};
const HOUR_MS = 3_600_000;
const FILED_AT = Date.UTC(2026, 9, 9, 7);

function folded<State>({ state, at }: { state: State; at: number }): StoredProjection<State> {
  return {
    state,
    cursor: { acceptedAt: at, eventId: `event_${randomUUID()}` },
    occurredAt: at,
    createdAt: at,
    updatedAt: at,
    version: "2026-10-09",
  };
}

/** An insight its owner saved from a chat; a case overrides whose it is and when it was filed. */
function insight(overrides: Partial<InsightState> = {}): InsightState {
  return {
    title: "Checkout errors doubled",
    body: "Checkout errors doubled overnight.",
    tone: "bad",
    topic: null,
    validDays: 7,
    lwql: null,
    replay: null,
    source: null,
    board: null,
    filedVia: "chat",
    audience: "person",
    ownerUserId: OWNER,
    filedByUserId: OWNER,
    findingKey: null,
    actions: [],
    draft: null,
    turnSource: null,
    filedAt: FILED_AT,
    renewedAt: null,
    ...overrides,
  };
}

/** What a refused single read answers, without the id that was asked for. */
async function refusalOf(read: Promise<unknown>) {
  const refusal: unknown = await read.then(
    () => {
      throw new Error("The read was not refused");
    },
    (error: unknown) => error,
  );
  if (!(refusal instanceof InsightNotFoundError)) throw refusal;
  return { code: refusal.code, message: refusal.message, httpStatus: refusal.httpStatus };
}

function contractCases(backend: Backend): void {
  /** Writes the insight row the way the fold does, and answers its id. */
  const file = async ({
    projectId = backend.projectId(),
    ...overrides
  }: Partial<InsightState> & { projectId?: string } = {}) => {
    const insightId = `insight_${randomUUID()}`;
    const state = insight(overrides);
    await backend.repositories().insightProjection.store(folded({ state, at: state.filedAt }), {
      tenantId: createTenantId(projectId),
      aggregateId: insightId,
      key: insightId,
    });
    return insightId;
  };

  /** Writes one reader's row on an insight the way the fold does. */
  const act = async ({
    insightId,
    userId,
    state,
  }: {
    insightId: string;
    userId: string;
    state: Partial<InsightReaderState>;
  }) =>
    backend
      .repositories()
      .insightReaderProjection.store(
        folded({ state: { ...NO_READER_STATE, ...state }, at: FILED_AT }),
        {
          tenantId: createTenantId(backend.projectId()),
          aggregateId: insightId,
          key: insightReaderKey({ insightId, userId }),
        },
      );

  /** Folds one member's acts on an insight in order, and writes their row as the fold does. */
  const actInOrder = async ({
    insightId,
    userId,
    acts,
  }: {
    insightId: string;
    userId: string;
    acts: { type: string; version: string; at: number; data?: Record<string, unknown> }[];
  }) => {
    const state = acts.reduce(
      (current, { type, version, at, data = {} }) =>
        applyInsightReaderEvent(
          current,
          STORED_EVENT.parse({
            id: `event_${randomUUID()}`,
            aggregateId: insightId,
            aggregateType: INSIGHT_AGGREGATE_TYPE,
            tenantId: backend.projectId(),
            createdAt: at,
            occurredAt: at,
            type,
            version,
            data: { insightId, userId, ...data },
          }),
        ),
      NO_READER_STATE,
    );
    await act({ insightId, userId, state });
  };

  const teamFeedOf = (userId: string) =>
    backend.repositories().insights.findTeamForReader({
      projectId: backend.projectId(),
      userId,
      limit: 500,
    });

  const fileForTeam = (overrides: Partial<InsightState> & { projectId?: string } = {}) =>
    file({ filedVia: "run", audience: "team", ownerUserId: null, ...overrides });

  const inboxOf = (userId: string) =>
    backend.repositories().insights.findForReader({
      projectId: backend.projectId(),
      userId,
      limit: 500,
    });

  const read = ({ insightId, userId }: { insightId: string; userId: string }) =>
    backend
      .repositories()
      .insights.getForReader({ projectId: backend.projectId(), insightId, userId });

  describe("when a member owns an insight", () => {
    /** @scenario "A single insight is read by its owner alone" */
    it("answers the owner the insight with their own state, and refuses another member as an unknown id", async () => {
      const insightId = await file();
      await act({ insightId, userId: OWNER, state: { seenAt: FILED_AT, keptAt: FILED_AT } });
      // A row the shared inbox left behind: another member's act on it moves nothing.
      await act({ insightId, userId: OTHER, state: { archivedAt: FILED_AT } });

      await expect(read({ insightId, userId: OWNER })).resolves.toMatchObject({
        id: insightId,
        ownerUserId: OWNER,
        seenAt: FILED_AT,
        archivedAt: null,
        keptAt: FILED_AT,
      });
      const unknown = await refusalOf(read({ insightId: "insight_unknown", userId: OTHER }));
      expect(unknown).toEqual({
        code: "insight_not_found",
        message: "Insight not found.",
        httpStatus: 404,
      });
      await expect(refusalOf(read({ insightId, userId: OTHER }))).resolves.toEqual(unknown);
    });

    it("lists it for the owner and for nobody else, in this project only", async () => {
      const insightId = await file();
      await file({ projectId: backend.otherProjectId() });

      await expect(inboxOf(OTHER)).resolves.toEqual([]);
      const owned = await inboxOf(OWNER);
      expect(owned.map((entry) => entry.id)).toEqual([insightId]);
      await expect(
        refusalOf(
          backend.repositories().insights.getForReader({
            projectId: backend.otherProjectId(),
            insightId,
            userId: OWNER,
          }),
        ),
      ).resolves.toMatchObject({ code: "insight_not_found" });
    });
  });

  describe("when the owner is not the person who filed the insight", () => {
    it("answers the owner and refuses the filer", async () => {
      const insightId = await file({ ownerUserId: OWNER, filedByUserId: OTHER });

      await expect(read({ insightId, userId: OWNER })).resolves.toMatchObject({ id: insightId });
      await expect(inboxOf(OTHER)).resolves.toEqual([]);
      await expect(refusalOf(read({ insightId, userId: OTHER }))).resolves.toMatchObject({
        code: "insight_not_found",
      });
    });
  });

  describe("when an insight names no owner and nobody who filed it", () => {
    it("answers it to nobody", async () => {
      const insightId = await file({ ownerUserId: null, filedByUserId: null });

      await expect(inboxOf(OWNER)).resolves.toEqual([]);
      await expect(refusalOf(read({ insightId, userId: OWNER }))).resolves.toMatchObject({
        code: "insight_not_found",
      });
    });
  });

  describe("when a later run renewed an insight that holds a key", () => {
    /** @scenario "An insight's key and the day it was renewed are stored with it" */
    it("answers the owner its key and when it was renewed, and neither for one saved from a chat", async () => {
      const renewedAt = FILED_AT + 24 * HOUR_MS;
      const renewed = await file({
        filedVia: "run",
        filedByUserId: null,
        findingKey: "checkout-errors-doubled",
        renewedAt,
      });
      const saved = await file({ filedAt: FILED_AT - HOUR_MS });

      await expect(read({ insightId: renewed, userId: OWNER })).resolves.toMatchObject({
        id: renewed,
        findingKey: "checkout-errors-doubled",
        filedAt: FILED_AT,
        renewedAt,
      });
      const inbox = await inboxOf(OWNER);
      expect(inbox.map((entry) => [entry.id, entry.findingKey, entry.renewedAt])).toEqual([
        [renewed, "checkout-errors-doubled", renewedAt],
        [saved, null, null],
      ]);
    });
  });

  describe("when a run filed an insight with actions and a draft, and its owner postponed it", () => {
    /** @scenario "The read model round-trips actions, draft and postponement" */
    it("answers the owner the same actions in order, the draft and the postponed date", async () => {
      const actions = [
        { id: "a_0123456789", label: "Fix it", prompt: "Open a fix for checkout.\nKeep it small." },
        { id: "a_abcdefabcd", label: "Not needed", prompt: "" },
      ];
      const draft = { body: "We rolled back the release.", header: "Status update" };
      const postponedUntil = FILED_AT + 72 * HOUR_MS;
      const insightId = await file({ filedVia: "run", filedByUserId: null, actions, draft });
      await act({ insightId, userId: OWNER, state: { postponedUntil } });
      const plain = await file({ filedAt: FILED_AT - HOUR_MS, draft: { ...draft, header: null } });

      await expect(read({ insightId, userId: OWNER })).resolves.toMatchObject({
        actions,
        draft,
        postponedUntil,
      });
      const inbox = await inboxOf(OWNER);
      expect(
        inbox.map((entry) => [entry.id, entry.actions, entry.draft, entry.postponedUntil]),
      ).toEqual([
        [insightId, actions, draft, postponedUntil],
        [plain, [], { ...draft, header: null }, null],
      ]);
    });
  });

  describe("when a person row names no owner and member A filed it", () => {
    /** @scenario "A null owner on a person row still means its filer's" */
    it("answers it to its filer, and to member B in neither feed nor by id", async () => {
      const insightId = await file({ ownerUserId: null, filedByUserId: OWNER });

      const owned = await inboxOf(OWNER);
      expect(owned.map((entry) => [entry.id, entry.ownerUserId])).toEqual([[insightId, OWNER]]);
      await expect(inboxOf(OTHER)).resolves.toEqual([]);
      await expect(teamFeedOf(OTHER)).resolves.toEqual([]);
      await expect(refusalOf(read({ insightId, userId: OTHER }))).resolves.toMatchObject({
        code: "insight_not_found",
      });
    });
  });

  describe("when member A's team turn filed a team insight", () => {
    it("lists it in every member's team feed and in no personal feed, its filer's included", async () => {
      const insightId = await fileForTeam({ filedByUserId: OWNER });
      await fileForTeam({ projectId: backend.otherProjectId() });

      for (const userId of [OWNER, OTHER, NOT_ON_TEAM]) {
        const team = await teamFeedOf(userId);
        expect(team.map((entry) => [entry.id, entry.audience, entry.ownerUserId])).toEqual([
          [insightId, "team", null],
        ]);
        await expect(inboxOf(userId)).resolves.toEqual([]);
      }
      await expect(read({ insightId, userId: OTHER })).resolves.toMatchObject({
        id: insightId,
        audience: "team",
        ownerUserId: null,
      });
    });

    it("leaves the personal insights out of the team feed, and counts the limit over team ones", async () => {
      await file({ filedAt: FILED_AT + 3 * HOUR_MS });
      await fileForTeam({ filedAt: FILED_AT });
      const second = await fileForTeam({ filedAt: FILED_AT + HOUR_MS });
      const third = await fileForTeam({ filedAt: FILED_AT + 2 * HOUR_MS });

      const newest = await backend.repositories().insights.findTeamForReader({
        projectId: backend.projectId(),
        userId: OTHER,
        limit: 2,
      });

      expect(newest.map((entry) => entry.id)).toEqual([third, second]);
    });
  });

  describe("when members act on a team insight", () => {
    /** @scenario "Seen, kept, done and postponed on a team insight are per member" */
    it("answers each member their own state, and one who did nothing reads it unseen", async () => {
      const insightId = await fileForTeam();
      const until = FILED_AT + 72 * HOUR_MS;
      await actInOrder({
        insightId,
        userId: OWNER,
        acts: [
          {
            type: INSIGHT_EVENT_TYPES.SEEN,
            version: INSIGHT_EVENT_VERSIONS.SEEN,
            at: FILED_AT + 1,
          },
          {
            type: INSIGHT_EVENT_TYPES.KEPT,
            version: INSIGHT_EVENT_VERSIONS.KEPT,
            at: FILED_AT + 2,
          },
        ],
      });
      await actInOrder({
        insightId,
        userId: OTHER,
        acts: [
          {
            type: INSIGHT_EVENT_TYPES.POSTPONED,
            version: INSIGHT_EVENT_VERSIONS.POSTPONED,
            at: FILED_AT + 3,
            data: { until },
          },
          {
            type: INSIGHT_EVENT_TYPES.ARCHIVED,
            version: INSIGHT_EVENT_VERSIONS.ARCHIVED,
            at: FILED_AT + 4,
          },
        ],
      });

      const [ownFeed] = await teamFeedOf(OWNER);
      const [otherFeed] = await teamFeedOf(OTHER);
      const [notOnTeamFeed] = await teamFeedOf(NOT_ON_TEAM);

      expect(ownFeed).toMatchObject({
        id: insightId,
        seenAt: FILED_AT + 1,
        keptAt: FILED_AT + 2,
        archivedAt: null,
      });
      expect(otherFeed).toMatchObject({ id: insightId, archivedAt: FILED_AT + 4 });
      expect(notOnTeamFeed).toMatchObject({
        id: insightId,
        seenAt: null,
        archivedAt: null,
        keptAt: null,
        postponedUntil: null,
      });
    });
  });

  describe("when members reacted to team insights", () => {
    it("answers each team insight the filters match with its members' own state, and no one else", async () => {
      const first = await fileForTeam({ filedAt: FILED_AT + HOUR_MS, turnSource: TURN_SOURCE });
      const second = await fileForTeam({
        filedAt: FILED_AT,
        turnSource: { ...TURN_SOURCE, ref: { monitorId: "m2", idempotencyKey: "k1" } },
      });
      const personal = await file({ turnSource: TURN_SOURCE });
      await act({ insightId: first, userId: OWNER, state: { seenAt: FILED_AT, keptAt: FILED_AT } });
      await act({
        insightId: first,
        userId: OTHER,
        state: { actedAt: FILED_AT, actionKind: "action", actionId: "a_0123456789" },
      });
      await act({ insightId: second, userId: OTHER, state: { postponedAt: FILED_AT } });
      await act({ insightId: personal, userId: OWNER, state: { seenAt: FILED_AT } });
      const readersOf = (filters: { insightIds?: string[]; turnSource?: typeof TURN_SOURCE }) =>
        backend
          .repositories()
          .insights.findTeamReaders({ projectId: backend.projectId(), limit: 500, ...filters });

      const both = await readersOf({ insightIds: [first, second, personal] });
      expect(both).toEqual([
        {
          insightId: first,
          members: [
            {
              ...NO_READER_STATE,
              userId: OTHER,
              actedAt: FILED_AT,
              actionKind: "action",
              actionId: "a_0123456789",
            },
            { ...NO_READER_STATE, userId: OWNER, seenAt: FILED_AT, keptAt: FILED_AT },
          ],
        },
        {
          insightId: second,
          members: [{ ...NO_READER_STATE, userId: OTHER, postponedAt: FILED_AT }],
        },
      ]);
      await expect(readersOf({ turnSource: TURN_SOURCE })).resolves.toEqual([both[0]]);
      await expect(readersOf({ insightIds: [personal] })).resolves.toEqual([]);
      await expect(
        backend.repositories().insights.findTeamReaders({
          projectId: backend.otherProjectId(),
          insightIds: [first],
          limit: 500,
        }),
      ).resolves.toEqual([]);
    });
  });

  describe("when team insights were filed from turn sources", () => {
    it("finds the team insight of that exact source in this project, whatever the ref's key order", async () => {
      const insightId = await fileForTeam({ turnSource: TURN_SOURCE });
      await fileForTeam({
        turnSource: { ...TURN_SOURCE, ref: { monitorId: "m1", idempotencyKey: "k2" } },
      });
      await file({ turnSource: TURN_SOURCE });
      await fileForTeam({ projectId: backend.otherProjectId(), turnSource: TURN_SOURCE });
      const bySource = (projectId: string, ref: Record<"monitorId" | "idempotencyKey", string>) =>
        backend.repositories().insights.findTeamBySource({
          projectId,
          turnSource: { kind: "evaluation_investigation", ref },
        });

      const found = await bySource(backend.projectId(), { idempotencyKey: "k1", monitorId: "m1" });
      expect(found.map((record) => [record.id, record.turnSource])).toEqual([
        [insightId, TURN_SOURCE],
      ]);
      expect(found[0]).not.toHaveProperty("seenAt");
      await expect(
        bySource(backend.projectId(), { monitorId: "m1", idempotencyKey: "k9" }),
      ).resolves.toEqual([]);
    });
  });

  describe("when two members each filed insights in the project", () => {
    /** @scenario "A read's limit counts the owner's insights only" */
    it("answers a read limited to 2 the owner's own 2 newest", async () => {
      await file({ filedAt: FILED_AT });
      const second = await file({ filedAt: FILED_AT + HOUR_MS });
      const third = await file({ filedAt: FILED_AT + 2 * HOUR_MS });
      for (const hours of [3, 4, 5]) {
        await file({
          ownerUserId: OTHER,
          filedByUserId: OTHER,
          filedAt: FILED_AT + hours * HOUR_MS,
        });
      }

      const newest = await backend.repositories().insights.findForReader({
        projectId: backend.projectId(),
        userId: OWNER,
        limit: 2,
      });

      expect(newest.map((entry) => entry.id)).toEqual([third, second]);
    });
  });
}

describe("given the memory insight repositories", () => {
  let repositories: InsightRepositories;

  beforeEach(() => {
    repositories = MemoryInsightRepositories.create();
  });

  contractCases({
    repositories: () => repositories,
    projectId: () => "project-1",
    otherProjectId: () => "project-2",
  });
});

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createTestLogger().logger,
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
  return connection.client;
}

describe.skipIf(!databaseUrl)("given the Postgres insight repositories", () => {
  const projectId = `insight-contract-${randomUUID()}`;
  const otherProjectId = `${projectId}-other`;

  const clean = () =>
    cleanupTestRows(database(), [
      ["insightReaderProjection", { projectId }],
      ["insightReaderProjection", { projectId: otherProjectId }],
      ["insightProjection", { projectId }],
      ["insightProjection", { projectId: otherProjectId }],
    ]);

  beforeEach(clean);

  afterAll(async () => {
    try {
      await clean();
    } finally {
      await connection?.closeOnce();
    }
  });

  const repositories = () => PostgresInsightRepositories.create({ prisma: database() });

  contractCases({
    repositories,
    projectId: () => projectId,
    otherProjectId: () => otherProjectId,
  });

  describe("when an insight row was written before the owner column existed", () => {
    /** @scenario "An insight stored before owners existed belongs to whoever filed it" */
    it("answers it to the person who filed it, and to nobody else", async () => {
      const insightId = `insight_${randomUUID()}`;
      // The row as an image without the column writes it: no owner, only who filed it.
      await database().insightProjection.create({
        data: {
          id: insightId,
          projectId,
          title: "Checkout errors doubled",
          body: "Checkout errors doubled overnight.",
          tone: "bad",
          validDays: 7,
          filedByUserId: OWNER,
          filedAt: FILED_AT,
          createdAt: FILED_AT,
          updatedAt: FILED_AT,
          occurredAt: FILED_AT,
          acceptedAt: FILED_AT,
          lastEventId: "event-1",
          projectionVersion: "2026-10-09",
        },
      });
      const scope = { projectId, insightId };

      const owned = await repositories().insights.findForReader({
        projectId,
        userId: OWNER,
        limit: 500,
      });

      expect(owned).toEqual([
        expect.objectContaining({
          id: insightId,
          ownerUserId: OWNER,
          actions: [],
          draft: null,
          postponedUntil: null,
        }),
      ]);
      await expect(
        repositories().insights.getForReader({ ...scope, userId: OWNER }),
      ).resolves.toMatchObject({ id: insightId, ownerUserId: OWNER });
      await expect(
        repositories().insights.findForReader({ projectId, userId: OTHER, limit: 500 }),
      ).resolves.toEqual([]);
      await expect(
        refusalOf(repositories().insights.getForReader({ ...scope, userId: OTHER })),
      ).resolves.toMatchObject({ code: "insight_not_found" });
    });
  });
});
