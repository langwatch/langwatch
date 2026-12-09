// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { PrismaRepository } from "@langwatch/prisma-client";

import type { DigestArmedSwitch } from "../../rules/digest-rollout.rules.ts";
import type {
  DigestAudienceRepository,
  DigestSettingsRecord,
} from "../digest-audience.repository.ts";

const SETTINGS_ID = "singleton";

export class PrismaDigestAudienceRepository
  extends PrismaRepository.for("DigestSubscription", "DigestSettings")
  implements DigestAudienceRepository
{
  static readonly create = this.factory((prisma) => new PrismaDigestAudienceRepository(prisma));

  async findUnsubscribed({ userIds }: { userIds: readonly string[] }): Promise<string[]> {
    const rows = await this.prisma.digestSubscription.findMany({
      where: { userId: { in: [...userIds] }, unsubscribedAt: { not: null } },
      select: { userId: true },
    });
    return rows.map((row) => row.userId);
  }

  async unsubscribe({
    userId,
    sendId,
    at,
  }: {
    userId: string;
    sendId: string;
    at: number;
  }): Promise<void> {
    const columns = { unsubscribedAt: new Date(at), unsubscribedFromSendId: sendId };
    await this.prisma.digestSubscription.upsert({
      where: { userId },
      create: { userId, ...columns },
      update: columns,
    });
  }

  async resubscribe({ userId }: { userId: string }): Promise<void> {
    await this.prisma.digestSubscription.updateMany({
      where: { userId },
      data: { unsubscribedAt: null, unsubscribedFromSendId: null },
    });
  }

  async forgetUser({ userId }: { userId: string }): Promise<void> {
    await this.prisma.digestSubscription.deleteMany({ where: { userId } });
  }

  async getSettings(): Promise<DigestSettingsRecord> {
    const row = await this.prisma.digestSettings.findUnique({ where: { id: SETTINGS_ID } });
    // A Postgres list column has no null, so the empty list stands for "every organization".
    const listed = row?.armedOrganizationIds ?? [];
    return {
      armed: row?.armed ?? false,
      organizationIds: listed.length > 0 ? listed : null,
      lastPlannedWeek: row?.lastPlannedWeek ?? null,
    };
  }

  async setArmed({ armed, organizationIds }: DigestArmedSwitch): Promise<void> {
    const columns = { armed, armedOrganizationIds: [...(organizationIds ?? [])] };
    await this.prisma.digestSettings.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID, ...columns },
      update: columns,
    });
  }

  async markPlanned({ isoWeek }: { isoWeek: string }): Promise<void> {
    await this.prisma.digestSettings.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID, lastPlannedWeek: isoWeek },
      update: { lastPlannedWeek: isoWeek },
    });
  }
}
