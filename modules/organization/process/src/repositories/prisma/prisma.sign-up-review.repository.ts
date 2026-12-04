import { PrismaRepository } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate, toDate } from "@langwatch/time";

import type { SignUpReviewRepository, SignUpReviewRow } from "../sign-up-review.repository.ts";

type PrismaSignUpReviewDatabase = Pick<PrismaClient, "signUpReview">;

export class PrismaSignUpReviewRepository
  extends PrismaRepository.for("SignUpReview")
  implements SignUpReviewRepository
{
  private constructor(prisma: PrismaSignUpReviewDatabase) {
    super(prisma);
  }

  static create(prisma: PrismaSignUpReviewDatabase): PrismaSignUpReviewRepository {
    return new PrismaSignUpReviewRepository(prisma);
  }

  /** One read on the primary key. */
  async find({ userId }: { userId: string }): Promise<SignUpReviewRow | null> {
    const row = await this.prisma.signUpReview.findUnique({ where: { userId } });
    if (!row) return null;
    return {
      userId: row.userId,
      screeningId: row.screeningId,
      underReview: row.underReview,
      settledAt: row.settledAt ? fromDate(row.settledAt) : null,
      createdAt: fromDate(row.createdAt),
    };
  }

  /** A concurrent first screening of the same account loses quietly to the one stored first. */
  async recordIfAbsent({ row }: { row: SignUpReviewRow }): Promise<void> {
    await this.prisma.signUpReview.createMany({
      data: [
        {
          userId: row.userId,
          screeningId: row.screeningId,
          underReview: row.underReview,
          settledAt: row.settledAt ? toDate(row.settledAt) : null,
          createdAt: toDate(row.createdAt),
        },
      ],
      skipDuplicates: true,
    });
  }

  async settle({
    userId,
    at,
  }: {
    userId: string;
    at: SignUpReviewRow["createdAt"];
  }): Promise<boolean> {
    const { count } = await this.prisma.signUpReview.updateMany({
      where: { userId, underReview: true },
      data: { underReview: false, settledAt: toDate(at) },
    });
    return count > 0;
  }

  async deleteForUser({ userId }: { userId: string }): Promise<void> {
    await this.prisma.signUpReview.deleteMany({ where: { userId } });
  }
}
