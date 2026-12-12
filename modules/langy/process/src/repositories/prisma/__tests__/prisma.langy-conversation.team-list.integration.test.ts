/**
 * @vitest-environment node
 * A former team member's list against a real Postgres: their own rows without any team row, and
 * their closed team rows by creation time, never by the team's activity.
 * Spec: specs/langy/team-conversation.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaLangyConversationRepository } from "../prisma.langy-conversation.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const RUN = `team-list-${randomUUID()}`;
const PROJECT_ID = `proj-${RUN}`;
const READER = `ada-${RUN}`;
const OTHER = `kay-${RUN}`;
const RECENT_PROJECT_ID = `proj-recent-${RUN}`;
const ELSEWHERE_PROJECT_ID = `proj-elsewhere-${RUN}`;

function conversation({
  projectId = PROJECT_ID,
  conversationId,
  userId = READER,
  visibility,
  lastActivityAt = null,
  createdAt,
  archivedAt = null,
}: {
  projectId?: string;
  conversationId: string;
  userId?: string;
  /** Absent: a row an image that does not know the column wrote, which reads as private. */
  visibility?: "team" | "private";
  lastActivityAt?: number | null;
  createdAt: number;
  archivedAt?: number | null;
}) {
  return {
    projectId,
    ConversationId: conversationId,
    UserId: userId,
    TitleSource: "derived" as const,
    Status: "idle",
    ...(visibility ? { Visibility: visibility } : {}),
    LastActivityAt: lastActivityAt,
    ArchivedAt: archivedAt,
    CreatedAt: createdAt,
    UpdatedAt: createdAt,
    OccurredAt: createdAt,
    AcceptedAt: createdAt,
    LastEventId: `event-${conversationId}`,
    ProjectionVersion: "1",
  };
}

/** The project's recent-team fixture: a tie, a null activity, and rows the read must skip. */
function recentTeamRows() {
  const team = { projectId: RECENT_PROJECT_ID, visibility: "team" as const, createdAt: 1 };
  return [
    conversation({ ...team, conversationId: `r-old-${RUN}`, lastActivityAt: 1 }),
    conversation({ ...team, conversationId: `r-new-${RUN}`, lastActivityAt: 9 }),
    conversation({ ...team, conversationId: `r-tie-a-${RUN}`, lastActivityAt: 5 }),
    conversation({ ...team, conversationId: `r-tie-b-${RUN}`, lastActivityAt: 5 }),
    conversation({ ...team, conversationId: `r-quiet-${RUN}` }),
    conversation({
      projectId: RECENT_PROJECT_ID,
      conversationId: `r-private-${RUN}`,
      visibility: "private",
      lastActivityAt: 99,
      createdAt: 1,
    }),
    conversation({
      ...team,
      conversationId: `r-archived-${RUN}`,
      lastActivityAt: 98,
      archivedAt: 2,
    }),
    conversation({
      ...team,
      projectId: ELSEWHERE_PROJECT_ID,
      conversationId: `r-elsewhere-${RUN}`,
      lastActivityAt: 97,
    }),
  ];
}

describe.skipIf(!databaseUrl)("given a former team member's conversations", () => {
  let connection: PrismaConnection;
  let repository: PrismaLangyConversationRepository;

  beforeAll(async () => {
    if (!databaseUrl) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:langy:team-list:test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    repository = PrismaLangyConversationRepository.create(connection.client);

    await connection.client.langyConversationProjection.createMany({
      data: [
        conversation({ conversationId: `conv-legacy-${RUN}`, lastActivityAt: 3_000, createdAt: 1 }),
        conversation({
          conversationId: `conv-private-${RUN}`,
          visibility: "private",
          lastActivityAt: 10,
          createdAt: 1,
        }),
        conversation({
          conversationId: `conv-team-new-${RUN}`,
          visibility: "team",
          lastActivityAt: 5_000,
          createdAt: 2_000,
        }),
        conversation({
          conversationId: `conv-team-old-${RUN}`,
          visibility: "team",
          lastActivityAt: 9_000,
          createdAt: 1_000,
        }),
        conversation({
          conversationId: `conv-team-archived-${RUN}`,
          visibility: "team",
          createdAt: 1_500,
          archivedAt: 1_600,
        }),
        conversation({
          conversationId: `conv-team-other-${RUN}`,
          userId: OTHER,
          visibility: "team",
          createdAt: 1_800,
        }),
        ...recentTeamRows(),
      ],
    });
  });

  afterAll(async () => {
    for (const projectId of [PROJECT_ID, RECENT_PROJECT_ID, ELSEWHERE_PROJECT_ID]) {
      await connection.client.langyConversationProjection.deleteMany({ where: { projectId } });
    }
    await connection.client.$disconnect();
  });

  describe("when their own rows are read without team rows", () => {
    it("keeps a row with no stored visibility and leaves every team row out", async () => {
      const rows = await repository.findAllForUser({
        projectId: PROJECT_ID,
        userId: READER,
        teamRows: "none",
        limit: 10,
      });

      expect(rows.map(({ id }) => id)).toEqual([`conv-legacy-${RUN}`, `conv-private-${RUN}`]);
    });
  });

  describe("when their team rows are read by creation time", () => {
    /** @scenario "Recent chats shows closed team conversations and keeps private ones" */
    /** @scenario "A closed team conversation does not show when the team last worked in it" */
    it("orders and keys them by when they were created, never by the team's activity", async () => {
      const rows = await repository.findVisibleTeamRowsByCreation({
        projectId: PROJECT_ID,
        userId: READER,
        limit: 10,
      });

      expect(rows.map(({ id, cursorActivityAtMs }) => ({ id, cursorActivityAtMs }))).toEqual([
        { id: `conv-team-new-${RUN}`, cursorActivityAtMs: 2_000 },
        { id: `conv-team-old-${RUN}`, cursorActivityAtMs: 1_000 },
      ]);
    });

    it("resumes after a row, or keeps every row created at that time when no id is given", async () => {
      const after = (before: { createdAtMs: number; id: string | null }) =>
        repository.findVisibleTeamRowsByCreation({
          projectId: PROJECT_ID,
          userId: READER,
          limit: 10,
          before,
        });

      const pastNew = await after({ createdAtMs: 2_000, id: `conv-team-new-${RUN}` });
      const atNew = await after({ createdAtMs: 2_000, id: null });

      expect(pastNew.map(({ id }) => id)).toEqual([`conv-team-old-${RUN}`]);
      expect(atNew.map(({ id }) => id)).toEqual([`conv-team-new-${RUN}`, `conv-team-old-${RUN}`]);
    });
  });

  describe("when the project's recent team conversations are read", () => {
    it("holds its open team rows only, latest activity first, nulls last, then id descending", async () => {
      const ids = await repository.findRecentTeamConversationIds({
        projectId: RECENT_PROJECT_ID,
        limit: 10,
      });

      expect(ids).toEqual(
        ["r-new", "r-tie-b", "r-tie-a", "r-old", "r-quiet"].map((name) => `${name}-${RUN}`),
      );
    });

    it("stops at the limit", async () => {
      const ids = await repository.findRecentTeamConversationIds({
        projectId: RECENT_PROJECT_ID,
        limit: 1,
      });

      expect(ids).toEqual([`r-new-${RUN}`]);
    });
  });
});
