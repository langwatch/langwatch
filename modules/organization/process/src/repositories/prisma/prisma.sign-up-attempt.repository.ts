import {
  signUpDoorSchema,
  signUpScreeningDeciderSchema,
  signUpScreeningDecisionSchema,
  signUpSignalIdSchema,
} from "@langwatch/organization-contract";
import { PrismaRepository } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate, toDate } from "@langwatch/time";
import { z } from "zod";

import type {
  SignUpAttemptRepository,
  SignUpAttemptReview,
  SignUpAttemptRow,
  SignUpAttemptState,
} from "../sign-up-attempt.repository.ts";

type PrismaSignUpAttemptDatabase = Pick<PrismaClient, "signUpAttempt">;

/** A null column is kept as the memory twin keeps it: SQL's <> alone would drop it. */
function seriesExclusions({
  excludingUserId,
  excludingName,
}: {
  excludingUserId: string | null;
  excludingName: string | null;
}) {
  return [
    ...(excludingUserId === null
      ? []
      : [{ OR: [{ userId: null }, { userId: { not: excludingUserId } }] }]),
    ...(excludingName === null
      ? []
      : [{ OR: [{ companyFoldedName: null }, { companyFoldedName: { not: excludingName } }] }]),
  ];
}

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
  companyName?: string | null;
  companySeriesKey?: string | null;
  companyFoldedName?: string | null;
  runnerDecision?: string | null;
  review?: string | null;
  createdAt: Date;
}>;

/** A value a newer release may have stored that this one does not know reads as none. */
const storedReviewSchema: z.ZodType<SignUpAttemptReview | null> = z
  .enum(["accepted", "switched_off"])
  .nullable()
  .catch(null);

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
        companyName: row.companyName ?? null,
        companySeriesKey: row.companySeriesKey ?? null,
        companyFoldedName: row.companyFoldedName ?? null,
        runnerDecision: row.runnerDecision ?? null,
        createdAt: toDate(row.createdAt),
      },
    });
  }

  /** One read on the primary key. */
  async findById({ screeningId }: { screeningId: string }): Promise<SignUpAttemptRow | null> {
    const row = await this.prisma.signUpAttempt.findUnique({ where: { screeningId } });
    return row ? rowOf(row) : null;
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

  /** One delete on the (email, createdAt) index. */
  async deleteForEmail({ email }: { email: string }): Promise<number> {
    const { count } = await this.prisma.signUpAttempt.deleteMany({ where: { email } });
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
      where: { email, door: { not: "company" }, createdAt: { gte: toDate(since) } },
      orderBy: { createdAt: "desc" },
    });
    return row ? rowOf(row) : null;
  }

  async findAwaitingCandidates({
    emails,
    since,
  }: {
    emails: readonly string[];
    since: SignUpAttemptRow["createdAt"];
  }): Promise<SignUpAttemptRow[]> {
    const rows = await this.prisma.signUpAttempt.findMany({
      where: {
        email: { in: [...emails] },
        door: { not: "company" },
        OR: [
          { createdAt: { gte: toDate(since) } },
          { userId: null, review: null, decision: { not: "allow" } },
          { decision: "allow" },
        ],
      },
    });
    return rows.map(rowOf);
  }

  async findState({ screeningId }: { screeningId: string }): Promise<SignUpAttemptState | null> {
    const row = await this.prisma.signUpAttempt.findUnique({ where: { screeningId } });
    return row ? stateOf(row) : null;
  }

  /** One read on the userId index, newest first; the first row per account wins. */
  async findLatestForUsers({
    userIds,
  }: {
    userIds: readonly string[];
  }): Promise<SignUpAttemptState[]> {
    if (userIds.length === 0) return [];
    const rows = await this.prisma.signUpAttempt.findMany({
      where: { userId: { in: [...userIds] } },
      orderBy: { createdAt: "desc" },
    });
    const latest = new Map<string, SignUpAttemptState>();
    for (const row of rows) {
      if (row.userId && !latest.has(row.userId)) latest.set(row.userId, stateOf(row));
    }
    return userIds.flatMap((userId) => {
      const state = latest.get(userId);
      return state ? [state] : [];
    });
  }

  async findOpenReviewsForUser({ userId }: { userId: string }): Promise<SignUpAttemptRow[]> {
    const rows = await this.prisma.signUpAttempt.findMany({
      where: { userId, decision: { not: "allow" }, review: null },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(rowOf);
  }

  async settleReview({
    screeningId,
    review,
  }: {
    screeningId: string;
    review: SignUpAttemptReview;
  }): Promise<void> {
    await this.prisma.signUpAttempt.updateMany({
      where: { screeningId },
      data: { review, underReview: false },
    });
  }

  /** The founder's own company screenings of this folded name since a moment, newest first. */
  async findCompanyScreeningsSince({
    userId,
    foldedName,
    since,
    limit,
  }: {
    userId: string;
    foldedName: string;
    since: SignUpAttemptRow["createdAt"];
    limit: number;
  }): Promise<SignUpAttemptRow[]> {
    const rows = await this.prisma.signUpAttempt.findMany({
      where: {
        userId,
        door: "company",
        companyFoldedName: foldedName,
        createdAt: { gte: toDate(since) },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return rows.map(rowOf);
  }

  /** One count on the (companySeriesKey, createdAt) index, with the same exclusions. */
  async countCompanySeries({
    seriesKey,
    since,
    before,
    excludingUserId,
    excludingName,
  }: {
    seriesKey: string;
    since: SignUpAttemptRow["createdAt"];
    before: SignUpAttemptRow["createdAt"];
    excludingUserId: string | null;
    excludingName: string | null;
  }): Promise<number> {
    return this.prisma.signUpAttempt.count({
      where: {
        companySeriesKey: seriesKey,
        createdAt: { gte: toDate(since), lt: toDate(before) },
        AND: seriesExclusions({ excludingUserId, excludingName }),
      },
    });
  }

  /** One read on the (companySeriesKey, createdAt) index; a row with no account is counted. */
  async findCompanySeriesNames({
    seriesKey,
    since,
    before,
    excludingUserId,
    excludingName,
    limit,
  }: {
    seriesKey: string;
    since: SignUpAttemptRow["createdAt"];
    before: SignUpAttemptRow["createdAt"];
    excludingUserId: string | null;
    excludingName: string | null;
    limit: number;
  }): Promise<string[]> {
    const excluding = seriesExclusions({ excludingUserId, excludingName });
    const rows = await this.prisma.signUpAttempt.findMany({
      where: {
        companySeriesKey: seriesKey,
        createdAt: { gte: toDate(since), lt: toDate(before) },
        ...(excluding.length > 0 ? { AND: excluding } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { companyName: true },
    });
    return rows.flatMap((row) => (row.companyName ? [row.companyName] : []));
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
    ...(row.companyName ? { companyName: row.companyName } : {}),
    ...(row.companySeriesKey ? { companySeriesKey: row.companySeriesKey } : {}),
    ...(row.companyFoldedName ? { companyFoldedName: row.companyFoldedName } : {}),
    ...runnerDecisionOf(row.runnerDecision),
    createdAt: fromDate(row.createdAt),
  };
}

/** A verdict this release does not know is left out, as an unknown signal is. */
function runnerDecisionOf(stored: string | null | undefined): Partial<SignUpAttemptRow> {
  const known = signUpScreeningDecisionSchema.safeParse(stored);
  return known.success ? { runnerDecision: known.data } : {};
}

function stateOf(row: StoredRow): SignUpAttemptState {
  return {
    row: rowOf(row),
    review: storedReviewSchema.parse(row.review ?? null),
  };
}
