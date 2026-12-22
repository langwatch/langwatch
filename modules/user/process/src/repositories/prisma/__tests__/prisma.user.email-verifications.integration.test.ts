/**
 * @vitest-environment node
 * Paging accounts' address confirmation in Postgres: ties on the change time page by id.
 * @see modules/user/specs/user.feature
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

import type { UserEmailVerificationRow } from "../../user.repository.ts";
import { PrismaUserRepository } from "../prisma.user.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const RUN = `email-verifications-${randomUUID()}`;
const PAGE = 100;
const AT = Date.UTC(2026, 0, 1);

describe.skipIf(!databaseUrl)("Prisma accounts' address confirmation, page by page", () => {
  let connection: PrismaConnection;
  let users: PrismaUserRepository;
  const activeIds: string[] = [];
  const otherIds: string[] = [];

  async function seed({
    label,
    updatedAt,
    deactivated = false,
  }: {
    label: string;
    updatedAt: number;
    deactivated?: boolean;
  }): Promise<string> {
    const { id } = await connection.client.user.create({
      data: {
        email: `${label}@${RUN}.example.test`,
        emailVerified: label.endsWith("0"),
        deactivatedAt: deactivated ? new Date(AT) : null,
        updatedAt: new Date(updatedAt),
      },
    });
    return id;
  }

  beforeAll(async () => {
    if (!databaseUrl) throw new Error("Test database URL is required");
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:user-email-verifications:test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    users = PrismaUserRepository.create({ prisma: connection.client });
    // 150 share one instant, so the first page boundary falls inside a tie; 100 share the next.
    for (let index = 0; index < 250; index++) {
      const updatedAt = index < 150 ? AT : AT + 1;
      activeIds.push(await seed({ label: `active-${index}`, updatedAt }));
    }
    await connection.client.account.create({
      data: { userId: activeIds[0]!, provider: "microsoft", providerAccountId: `${RUN}-ms` },
    });
    otherIds.push(await seed({ label: "deactivated", updatedAt: AT, deactivated: true }));
    otherIds.push(await seed({ label: "too-late", updatedAt: AT + 60_000 }));
  });

  afterAll(async () => {
    await connection.client.user.deleteMany({ where: { email: { contains: RUN } } });
    await connection.client.$disconnect();
  });

  /** @scenario "Paging accounts' address confirmation skips nobody when many share a change time" */
  it("reads every active account once across pages, ties included, and nothing past the bound", async () => {
    const userIds = [...activeIds, ...otherIds];
    const read: UserEmailVerificationRow[] = [];
    let after: { updatedAt: number; userId: string } | undefined;
    for (;;) {
      const page = await users.listEmailVerifications({
        after,
        upTo: AT + 1_000,
        limit: PAGE,
        userIds,
      });
      read.push(...page);
      const last = page.at(-1);
      if (!last || page.length < PAGE) break;
      after = { updatedAt: last.updatedAt, userId: last.id };
    }

    expect(read.map(({ id }) => id).toSorted()).toEqual(activeIds.toSorted());
    const first = read.find(({ id }) => id === activeIds[0]);
    expect(first).toEqual({
      id: activeIds[0],
      updatedAt: AT,
      emailVerified: true,
      providers: ["microsoft"],
    });
  });
});
