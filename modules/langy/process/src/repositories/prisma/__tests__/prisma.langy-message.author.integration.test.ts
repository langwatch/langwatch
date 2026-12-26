/**
 * @vitest-environment node
 * The message rows against a real Postgres keep who sent each message, so a team conversation
 * can name its authors; a replayed row gains its sender in place.
 * @see specs/langy/team-conversation.feature
 */
import { randomUUID } from "node:crypto";

import { createTenantId } from "@langwatch/eventing";
import type { LangyMessageProjectionRecord } from "@langwatch/langy-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import type { UserApi, UserFullProfile } from "@langwatch/user-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LangyPanelMessageAuthorsService } from "../../../features/panel/services/langy-panel-message-authors.service.ts";
import { PrismaLangyMessageProjectionRepository } from "../prisma.langy-message-projection.repository.ts";
import { PrismaLangyMessageRepository } from "../prisma.langy-message.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const PROJECT_ID = `proj-author-${RUN}`;
const CONVERSATION_ID = `conv-author-${RUN}`;

function row(overrides: Partial<LangyMessageProjectionRecord>): LangyMessageProjectionRecord {
  return {
    ConversationId: CONVERSATION_ID,
    MessageId: "m1",
    Role: "user",
    Parts: [{ type: "text", text: "Why did the run fail?" }],
    UserId: null,
    SourceEventId: `evt-m1-${RUN}`,
    OccurredAt: 1_000,
    AcceptedAt: 1_000,
    CreatedAt: 1_000,
    UpdatedAt: 1_000,
    ...overrides,
  };
}

/** The user lookup the authors service reads names from; anyone not listed has no account. */
function usersWith(accounts: { id: string; name: string }[]): Pick<UserApi, "getProfiles"> {
  return {
    getProfiles: async ({ userIds }) =>
      accounts
        .filter(({ id }) => userIds.includes(id))
        .map(({ id, name }): UserFullProfile => ({
          id,
          name,
          email: `${id}@shop.test`,
          emailVerified: true,
          image: null,
          pendingSsoSetup: false,
          createdAt: new Date(0),
          updatedAt: new Date(0),
          lastLoginAt: null,
          deactivatedAt: null,
          lastHomePath: null,
          tracesExplorerTourDismissedAt: null,
        })),
  };
}

describe.skipIf(!databaseUrl)("given the message rows of a team conversation", () => {
  let connection: PrismaConnection;
  let storage: PrismaLangyMessageProjectionRepository;
  let messages: PrismaLangyMessageRepository;
  const at = { tenantId: createTenantId(PROJECT_ID), aggregateId: CONVERSATION_ID };
  const read = () =>
    messages.findAllByConversation({ conversationId: CONVERSATION_ID, projectId: PROJECT_ID });

  beforeAll(() => {
    if (!databaseUrl) throw new Error("Test database URL is required");
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:langy:message-author:test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    storage = PrismaLangyMessageProjectionRepository.create(connection.client);
    messages = PrismaLangyMessageRepository.create(connection.client);
  });

  afterAll(async () => {
    try {
      await connection.client.langyMessageProjection.deleteMany({
        where: { projectId: PROJECT_ID },
      });
    } finally {
      if (connection) await PrismaShutdownService.create().shutdown(connection);
    }
  });

  describe("when the map writes a person's message and Langy's answer", () => {
    it("reads each back with its sender, and no one for the answer", async () => {
      await storage.append(row({ UserId: "user-2" }), at);
      await storage.append(
        row({
          MessageId: "m2",
          Role: "assistant",
          SourceEventId: `evt-m2-${RUN}`,
          CreatedAt: 2_000,
        }),
        at,
      );

      const rows = await read();

      expect(rows.map(({ id, userId }) => ({ id, userId }))).toEqual([
        { id: "m1", userId: "user-2" },
        { id: "m2", userId: null },
      ]);
    });
  });

  describe("when a replay writes a row stored before it kept its sender", () => {
    it("fills the sender in place", async () => {
      await storage.append(
        row({ MessageId: "m3", SourceEventId: `evt-m3-${RUN}`, CreatedAt: 3_000 }),
        at,
      );

      await storage.append(
        row({
          MessageId: "m3",
          SourceEventId: `evt-m3-${RUN}`,
          CreatedAt: 3_000,
          UserId: "user-1",
        }),
        at,
      );

      const replayed = (await read()).filter(({ id }) => id === "m3");
      expect(replayed.map(({ userId }) => userId)).toEqual(["user-1"]);
    });
  });

  describe("when a team conversation's read meets a row stored without its sender", () => {
    const OLD_CONVERSATION_ID = `conv-author-old-${RUN}`;
    const conversation = { visibility: "team", ownerUserId: "owner-1" } as const;
    const readOld = async () => {
      // Each case appends the same row safely: the store upserts by message id.
      await storage.append(
        row({
          ConversationId: OLD_CONVERSATION_ID,
          MessageId: "m4",
          SourceEventId: `evt-m4-${RUN}`,
        }),
        { tenantId: createTenantId(PROJECT_ID), aggregateId: OLD_CONVERSATION_ID },
      );
      return messages.findAllByConversation({
        conversationId: OLD_CONVERSATION_ID,
        projectId: PROJECT_ID,
      });
    };

    /** @scenario "An old message without its sender shows the conversation's starter" */
    it("names the conversation's starter", async () => {
      const rows = await readOld();
      const authorOf = await LangyPanelMessageAuthorsService.create({
        users: usersWith([{ id: "owner-1", name: "Ada" }]),
      }).authorsOf({ conversation, rows });

      expect(rows.map(({ userId }) => userId)).toEqual([null]);
      expect(rows.map((message) => authorOf(message))).toEqual([
        { userId: "owner-1", name: "Ada", image: null },
      ]);
    });

    /** @scenario "An old message without its sender shows the conversation's starter" */
    it("shows an unknown author when the starter's account is gone", async () => {
      const rows = await readOld();
      const authorOf = await LangyPanelMessageAuthorsService.create({
        users: usersWith([]),
      }).authorsOf({ conversation, rows });

      expect(rows.map((message) => authorOf(message))).toEqual([null]);
    });
  });
});
