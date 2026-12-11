/**
 * The support inbox's rows, over Prisma. Moved out of the application
 * process unchanged: every filter, selection, ordering and return shape is
 * the one the back office has always been served.
 */
import { generate } from "@langwatch/ksuid";
import {
  BUG_REPORT_SCREENING_REASONS,
  BUG_REPORT_SCREENING_VERDICTS,
  type BugReport,
  type BugReportCreateInput,
  type BugReportScreeningReason,
  type BugReportScreeningVerdict,
} from "@langwatch/ops-contract";
import { PrismaRepository } from "@langwatch/prisma-client";
import type { Prisma } from "@langwatch/prisma-client/generated";
import { type Instant, fromDate } from "@langwatch/time";

import type { BugReportScreeningFact } from "../../rules/bug-report-screening.rules.ts";
import type { BugReportRepository } from "../bug-report.repository.ts";

/**
 * The id prefix every report carries. Stated rather than imported: the
 * application's `KSUID_RESOURCES` is a browser-shared constant map, and one
 * entry reaching a server package would drag the whole map.
 */
const BUG_REPORT_KSUID_RESOURCE = "bugreport";

/** The columns a listing reads: everything but the stored transcript. */
const bugReportRowSelect = {
  id: true,
  createdAt: true,
  source: true,
  kind: true,
  title: true,
  summary: true,
  sessionTruncated: true,
  agent: true,
  contactEmail: true,
  cliVersion: true,
  linkedProjectId: true,
  metadata: true,
  screeningVerdict: true,
  screeningReasons: true,
  callerBucket: true,
  titleFingerprint: true,
} as const;

export class PrismaBugReportRepository
  extends PrismaRepository.for("BugReport")
  implements BugReportRepository
{
  static readonly create = this.factory((prisma) => new PrismaBugReportRepository(prisma));

  async create({ data }: { data: BugReportCreateInput }): Promise<BugReport> {
    return toBugReport(
      await this.prisma.bugReport.create({
        data: {
          ...data,
          // The Json column is written from a value this feature's own contract
          // shapes, so it is narrowed to Prisma's input JSON at the write.
          metadata: (data.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
          id: generate(BUG_REPORT_KSUID_RESOURCE).toString(),
        },
      }),
    );
  }

  async findAll({
    page,
    pageSize,
    search,
  }: {
    page: number;
    pageSize: number;
    search?: string | undefined;
  }): Promise<Omit<BugReport, "sessionData">[]> {
    const rows = await this.prisma.bugReport.findMany({
      where: findSearchWhere(search),
      select: bugReportRowSelect,
      orderBy: { createdAt: "desc" },
      skip: page * pageSize,
      take: pageSize,
    });

    return rows.map(toBugReport);
  }

  async findById({ id }: { id: string }): Promise<BugReport | null> {
    const row = await this.prisma.bugReport.findUnique({ where: { id } });

    return row ? toBugReport(row) : null;
  }

  count({ search }: { search?: string | undefined } = {}): Promise<number> {
    return this.prisma.bugReport.count({ where: findSearchWhere(search) });
  }

  async findScreeningFacts({
    since,
    until,
    limit,
  }: {
    since: number;
    until: number;
    limit: number;
  }): Promise<BugReportScreeningFact[]> {
    const rows = await this.prisma.bugReport.findMany({
      where: { createdAt: { gte: new Date(since), lt: new Date(until) } },
      select: {
        screeningVerdict: true,
        screeningReasons: true,
        callerBucket: true,
        titleFingerprint: true,
        linkedProjectId: true,
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return rows.map(({ linkedProjectId, ...row }) => ({
      ...row,
      linked: linkedProjectId !== null,
    }));
  }
}

/** A stored row as the contract declares it: an instant, and screening narrowed to its words. */
function toBugReport<
  TRow extends { createdAt: Date; screeningVerdict: string | null; screeningReasons: string[] },
>(
  row: TRow,
): Omit<TRow, "createdAt" | "screeningVerdict" | "screeningReasons"> & {
  createdAt: Instant;
  screeningVerdict: BugReportScreeningVerdict | null;
  screeningReasons: BugReportScreeningReason[];
} {
  const { createdAt, screeningVerdict: _verdict, screeningReasons: _reasons, ...rest } = row;
  return {
    ...rest,
    createdAt: fromDate(createdAt),
    screeningVerdict:
      BUG_REPORT_SCREENING_VERDICTS.find((verdict) => verdict === row.screeningVerdict) ?? null,
    screeningReasons: BUG_REPORT_SCREENING_REASONS.filter((reason) =>
      row.screeningReasons.includes(reason),
    ),
  };
}

function findSearchWhere(search: string | undefined): Prisma.BugReportWhereInput | undefined {
  const term = search?.trim();
  if (!term) return undefined;
  return {
    OR: [
      { title: { contains: term, mode: "insensitive" } },
      { summary: { contains: term, mode: "insensitive" } },
      { agent: { contains: term, mode: "insensitive" } },
      { contactEmail: { contains: term, mode: "insensitive" } },
      { linkedProjectId: { contains: term, mode: "insensitive" } },
    ],
  };
}
