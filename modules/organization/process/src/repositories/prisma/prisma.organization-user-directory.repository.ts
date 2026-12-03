import type { PrismaClient } from "@langwatch/prisma-client/generated";

import { OrganizationUserDirectoryRepository } from "../organization-user-directory.repository.ts";

/** Only what this repository touches, so composition names the slice it needs. */
type OrganizationUserDirectoryDatabase = Pick<PrismaClient, "user">;

/**
 * The organization's own reads of the `User` table: an invited address and the
 * legacy verified-email column, read narrowly through this module's own
 * repository, as every module does.
 */
export class PrismaOrganizationUserDirectoryRepository extends OrganizationUserDirectoryRepository {
  static create(
    database: OrganizationUserDirectoryDatabase,
  ): PrismaOrganizationUserDirectoryRepository {
    return new PrismaOrganizationUserDirectoryRepository(database);
  }

  private constructor(private readonly database: OrganizationUserDirectoryDatabase) {
    super();
  }

  async findUserIdByEmail(input: Readonly<{ email: string }>): Promise<string | null> {
    const user = await this.database.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });
    return user?.id ?? null;
  }

  /** The legacy verified-email column, for a user with no identity-ledger entry. */
  async findLegacyVerifiedEmail(userId: string): Promise<string | null> {
    const row = await this.database.user.findUnique({
      where: { id: userId },
      select: { email: true, emailVerified: true },
    });
    return row?.emailVerified ? (row.email ?? null) : null;
  }

  async findEmailsByIds(
    input: Readonly<{ userIds: readonly string[] }>,
  ): Promise<{ userId: string; email: string | null }[]> {
    if (input.userIds.length === 0) return [];
    const rows = await this.database.user.findMany({
      where: { id: { in: [...input.userIds] } },
      select: { id: true, email: true },
    });
    return rows.map((row) => ({ userId: row.id, email: row.email }));
  }
}
