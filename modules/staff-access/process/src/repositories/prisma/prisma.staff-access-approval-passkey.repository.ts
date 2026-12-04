import { PrismaRepository } from "@langwatch/prisma-client";
import type { PrismaClient, StaffAccessApprovalPasskey } from "@langwatch/prisma-client/generated";
import { fromDate, toDate } from "@langwatch/time";

import type {
  StaffAccessApprovalPasskeyRepository,
  StaffAccessApprovalPasskeyRow,
} from "../staff-access.repository.ts";

type ApprovalPasskeyDatabase = Pick<PrismaClient, "staffAccessApprovalPasskey">;

export class PrismaStaffAccessApprovalPasskeyRepository
  extends PrismaRepository.for("StaffAccessApprovalPasskey")
  implements StaffAccessApprovalPasskeyRepository
{
  static create(database: ApprovalPasskeyDatabase): PrismaStaffAccessApprovalPasskeyRepository {
    return new PrismaStaffAccessApprovalPasskeyRepository(database);
  }

  private constructor(private readonly database: ApprovalPasskeyDatabase) {
    super(database);
  }

  async findByUser({ userId }: { userId: string }): Promise<StaffAccessApprovalPasskeyRow[]> {
    const record = await this.database.staffAccessApprovalPasskey.findUnique({
      where: { userId },
    });
    return record ? [approvalPasskeyOf(record)] : [];
  }

  async put(row: StaffAccessApprovalPasskeyRow): Promise<void> {
    const data = {
      credentialId: row.credentialId,
      passkeyName: row.passkeyName,
      passkeyCreatedAt: toDate(row.passkeyCreatedAt),
      markedAt: toDate(row.markedAt),
    };
    await this.database.staffAccessApprovalPasskey.upsert({
      where: { userId: row.userId },
      create: { userId: row.userId, ...data },
      update: data,
    });
  }
}

function approvalPasskeyOf(record: StaffAccessApprovalPasskey): StaffAccessApprovalPasskeyRow {
  return {
    ...record,
    passkeyCreatedAt: fromDate(record.passkeyCreatedAt),
    markedAt: fromDate(record.markedAt),
  };
}
