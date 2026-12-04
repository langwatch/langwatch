import {
  signUpDoorSchema,
  signUpScreeningDeciderSchema,
  signUpScreeningDecisionSchema,
  signUpSignalIdSchema,
} from "@langwatch/organization-contract";
import { PrismaRepository } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate, toDate } from "@langwatch/time";

import type { SignUpAttemptRepository, SignUpAttemptRow } from "../sign-up-attempt.repository.ts";

type PrismaSignUpAttemptDatabase = Pick<PrismaClient, "signUpAttempt">;

type StoredRow = Readonly<{
  screeningId: string;
  email: string;
  name: string | null;
  door: string;
  decision: string;
  decidedBy: string;
  signalIds: string[];
  underReview: boolean;
  userId: string | null;
  createdAt: Date;
}>;

export class PrismaSignUpAttemptRepository
  extends PrismaRepository.for("SignUpAttempt")
  implements SignUpAttemptRepository
{
  private constructor(prisma: PrismaSignUpAttemptDatabase) {
    super(prisma);
  }

  static create(prisma: PrismaSignUpAttemptDatabase): PrismaSignUpAttemptRepository {
    return new PrismaSignUpAttemptRepository(prisma);
  }

  async create({ row }: { row: SignUpAttemptRow }): Promise<void> {
    await this.prisma.signUpAttempt.create({
      data: {
        screeningId: row.screeningId,
        email: row.email,
        name: row.name,
        door: row.door,
        decision: row.decision,
        decidedBy: row.decidedBy,
        signalIds: [...row.signalIds],
        underReview: row.underReview,
        userId: row.userId,
        createdAt: toDate(row.createdAt),
      },
    });
  }

  async linkUser({ screeningId, userId }: { screeningId: string; userId: string }): Promise<void> {
    await this.prisma.signUpAttempt.updateMany({ where: { screeningId }, data: { userId } });
  }

  async delete({ screeningId }: { screeningId: string }): Promise<void> {
    await this.prisma.signUpAttempt.deleteMany({ where: { screeningId } });
  }

  /** One delete on the createdAt index. */
  async deleteCreatedBefore({
    before,
  }: {
    before: SignUpAttemptRow["createdAt"];
  }): Promise<number> {
    const { count } = await this.prisma.signUpAttempt.deleteMany({
      where: { createdAt: { lt: toDate(before) } },
    });
    return count;
  }

  /** The linked rows name the addresses; then one delete over the account and those addresses. */
  async deleteForUser({ userId }: { userId: string }): Promise<number> {
    const linked = await this.prisma.signUpAttempt.findMany({
      where: { userId },
      select: { email: true },
    });
    const emails = [...new Set(linked.map((row) => row.email))];
    const { count } = await this.prisma.signUpAttempt.deleteMany({
      where: { OR: [{ userId }, ...(emails.length > 0 ? [{ email: { in: emails } }] : [])] },
    });
    return count;
  }

  /** One read on the (email, createdAt) index. */
  async findLatestSince({
    email,
    since,
  }: {
    email: string;
    since: SignUpAttemptRow["createdAt"];
  }): Promise<SignUpAttemptRow | null> {
    const row = await this.prisma.signUpAttempt.findFirst({
      where: { email, createdAt: { gte: toDate(since) } },
      orderBy: { createdAt: "desc" },
    });
    return row ? rowOf(row) : null;
  }
}

function rowOf(row: StoredRow): SignUpAttemptRow {
  return {
    screeningId: row.screeningId,
    email: row.email,
    name: row.name,
    door: signUpDoorSchema.parse(row.door),
    decision: signUpScreeningDecisionSchema.parse(row.decision),
    decidedBy: signUpScreeningDeciderSchema.parse(row.decidedBy),
    // A newer release may store a signal this one does not know: left out, not a failed read.
    signalIds: row.signalIds.flatMap((id) => {
      const known = signUpSignalIdSchema.safeParse(id);
      return known.success ? [known.data] : [];
    }),
    underReview: row.underReview,
    userId: row.userId,
    createdAt: fromDate(row.createdAt),
  };
}
