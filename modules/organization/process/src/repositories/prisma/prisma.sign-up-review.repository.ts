import { signUpScreeningDecisionSchema } from "@langwatch/organization-contract";
import { PrismaRepository, skipTenantCheck } from "@langwatch/prisma-client";
import type { PrismaClient, SignUpReview } from "@langwatch/prisma-client/generated";
import { fromDate, toDate } from "@langwatch/time";

import type { SignUpReviewRepository, SignUpReviewRow } from "../sign-up-review.repository.ts";

type PrismaSignUpReviewDatabase = Pick<PrismaClient, "signUpReview" | "$executeRaw">;

export class PrismaSignUpReviewRepository
  extends PrismaRepository.for("SignUpReview")
  implements SignUpReviewRepository
{
  private constructor(private readonly database: PrismaSignUpReviewDatabase) {
    super(database);
  }

  static create(prisma: PrismaSignUpReviewDatabase): PrismaSignUpReviewRepository {
    return new PrismaSignUpReviewRepository(prisma);
  }

  /** One read on the primary key. */
  async find({ userId }: { userId: string }): Promise<SignUpReviewRow | null> {
    const row = await this.prisma.signUpReview.findUnique({ where: { userId } });
    return row ? rowOf(row) : null;
  }

  /** One read on the primary key, for a page of accounts. */
  async findForUsers({ userIds }: { userIds: readonly string[] }): Promise<SignUpReviewRow[]> {
    if (userIds.length === 0) return [];
    const rows = await this.prisma.signUpReview.findMany({
      where: { userId: { in: [...userIds] } },
    });
    return rows.map(rowOf);
  }

  /** A concurrent first screening of the same account loses quietly to the one stored first. */
  async recordIfAbsent({ row }: { row: SignUpReviewRow }): Promise<void> {
    await this.prisma.signUpReview.createMany({
      data: [
        {
          userId: row.userId,
          screeningId: row.screeningId,
          decision: row.decision,
          underReview: row.underReview,
          settledAt: row.settledAt ? toDate(row.settledAt) : null,
          createdAt: toDate(row.createdAt),
        },
      ],
      skipDuplicates: true,
    });
  }

  /** One guarded update: only a row that never waited and was never accepted changes. */
  async holdForReview({
    userId,
    screeningId,
    decision,
  }: Pick<SignUpReviewRow, "userId" | "screeningId" | "decision">): Promise<boolean> {
    const count = await this.database.$executeRaw`
      ${skipTenantCheck({
        // Addressed by its user, the primary key; the table has no tenant column.
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "SignUpReview"
         SET "underReview" = true, "screeningId" = ${screeningId}, "decision" = ${decision}
       WHERE "userId" = ${userId} AND "underReview" = false AND "settledAt" IS NULL
    `;
    return count > 0;
  }

  /** One guarded update: only a row not yet accepted changes. */
  async settle({
    userId,
    at,
  }: {
    userId: string;
    at: SignUpReviewRow["createdAt"];
  }): Promise<boolean> {
    const count = await this.database.$executeRaw`
      ${skipTenantCheck({
        // Addressed by its user, the primary key; the table has no tenant column.
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "SignUpReview"
         SET "underReview" = false, "settledAt" = ${toDate(at)}
       WHERE "userId" = ${userId} AND "settledAt" IS NULL
    `;
    return count > 0;
  }

  async deleteForUser({ userId }: { userId: string }): Promise<void> {
    await this.prisma.signUpReview.deleteMany({ where: { userId } });
  }
}

function rowOf(row: SignUpReview): SignUpReviewRow {
  return {
    userId: row.userId,
    screeningId: row.screeningId,
    decision: signUpScreeningDecisionSchema.parse(row.decision),
    underReview: row.underReview,
    settledAt: row.settledAt ? fromDate(row.settledAt) : null,
    createdAt: fromDate(row.createdAt),
  };
}
