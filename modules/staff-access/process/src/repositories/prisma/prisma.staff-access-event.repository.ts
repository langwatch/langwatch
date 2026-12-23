/** The Postgres backend of the staff access trail: rows are only ever added and read. */
import { PrismaRepository, skipTenantCheck } from "@langwatch/prisma-client";
import type { PrismaClient, StaffAccessEvent } from "@langwatch/prisma-client/generated";
import { fromDate, type Instant, toDate } from "@langwatch/time";

import type {
  StaffAccessEventRepository,
  StaffAccessEventRow,
} from "../staff-access.repository.ts";

type EventDatabase = Pick<PrismaClient, "staffAccessEvent" | "$transaction">;

export class PrismaStaffAccessEventRepository
  extends PrismaRepository.for("StaffAccessEvent")
  implements StaffAccessEventRepository
{
  static create(database: EventDatabase): PrismaStaffAccessEventRepository {
    return new PrismaStaffAccessEventRepository(database);
  }

  private constructor(private readonly database: EventDatabase) {
    super(database);
  }

  async create(row: StaffAccessEventRow): Promise<void> {
    await this.database.staffAccessEvent.create({ data: { ...row, at: toDate(row.at) } });
  }

  async finish(input: {
    id: string;
    status: number;
    errorCode: string | null;
    durationMs: number;
    rowCount?: number;
    projectId?: string;
  }): Promise<void> {
    await this.database.staffAccessEvent.update({
      where: { id: input.id },
      data: {
        status: input.status,
        errorCode: input.errorCode,
        durationMs: input.durationMs,
        ...(input.rowCount === undefined ? {} : { rowCount: input.rowCount }),
        ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      },
    });
  }

  async findByRequest({ requestId }: { requestId: string }): Promise<StaffAccessEventRow[]> {
    const records = await this.database.staffAccessEvent.findMany({
      where: { requestId },
      orderBy: { at: "asc" },
    });
    return records.map(rowOf);
  }

  async findUnfinished(input: {
    requestId: string;
    functionNames: readonly string[];
    since: Instant;
  }): Promise<StaffAccessEventRow[]> {
    const records = await this.database.staffAccessEvent.findMany({
      where: {
        requestId: input.requestId,
        functionName: { in: [...input.functionNames] },
        at: { gte: toDate(input.since) },
        status: null,
      },
    });
    return records.map(rowOf);
  }

  async createWithinCap({
    row,
    since,
    cap,
  }: {
    row: StaffAccessEventRow;
    since: Instant;
    cap: number;
  }): Promise<boolean> {
    return this.database.$transaction(async (transaction) => {
      await transaction.$queryRaw`
        ${skipTenantCheck({
          // A staff access request is addressed by its own primary key; it has no tenant.
          SKIP_TENANT_CHECK: true,
        })}
        SELECT "id" FROM "StaffAccessRequest" WHERE "id" = ${row.requestId} FOR UPDATE
      `;
      const named = await transaction.staffAccessEvent.aggregate({
        where: { requestId: row.requestId, operation: row.operation, at: { gte: toDate(since) } },
        _sum: { rowCount: true },
      });
      if ((named._sum.rowCount ?? 0) + (row.rowCount ?? 0) > cap) return false;
      await transaction.staffAccessEvent.create({ data: { ...row, at: toDate(row.at) } });
      return true;
    });
  }
}

function rowOf(record: StaffAccessEvent): StaffAccessEventRow {
  return { ...record, at: fromDate(record.at) };
}
