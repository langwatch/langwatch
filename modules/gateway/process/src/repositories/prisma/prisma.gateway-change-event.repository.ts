/**
 * GatewayChangeEvent is the monotonic revision feed the Go gateway long-polls
 * via GET /api/internal/gateway/changes?since=<revision>. Any mutation to a
 * gateway-visible artifact (VK, budget, ModelProvider) must append here.
 */
import { skipTenantCheck } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { z } from "zod";

import type {
  GatewayChangeEventsRepository,
  AppendGatewayChangeEventInput,
  GatewayChangeEventKind,
  GatewayChangeHead,
} from "../gateway-change-event.repository.ts";
import type { GatewayPersistenceTransaction } from "../gateway-transaction.repository.ts";

/** The client slice the revision feed needs. */
type GatewayChangeEventDatabase = Pick<
  PrismaClient,
  "gatewayChangeEvent" | "$transaction" | "$queryRaw"
>;

export class PrismaGatewayChangeEventsRepository implements GatewayChangeEventsRepository {
  static create(database: GatewayChangeEventDatabase): PrismaGatewayChangeEventsRepository {
    return new PrismaGatewayChangeEventsRepository(database);
  }

  constructor(private readonly prisma: GatewayChangeEventDatabase) {}

  async append(
    input: AppendGatewayChangeEventInput,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<{ revision: bigint }> {
    if (!transaction) {
      return this.prisma.$transaction((tx) => this.append(input, tx));
    }
    const client = transaction as Prisma.TransactionClient;
    // One appender per organization until commit: a later revision committing first
    // would let the feed's cursor pass an earlier one (a revoke) before it is visible.
    await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`gateway-change-feed:${input.organizationId}`}, 0)) ${skipTenantCheck(
      {
        // A lock, not a read; its key is itself one organization's.
        SKIP_TENANT_CHECK: true,
      },
    )}`;
    const event = await client.gatewayChangeEvent.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId ?? null,
        kind: input.kind,
        virtualKeyId: input.virtualKeyId ?? null,
        budgetId: input.budgetId ?? null,
        modelProviderId: input.modelProviderId ?? null,
        payload: jsonInput(input.payload),
      },
      select: { revision: true },
    });
    return { revision: event.revision };
  }

  /**
   * Fetch events strictly greater than `since`. The gateway keeps its own
   * revision pointer and calls this repeatedly via the long-poll endpoint.
   */
  async since(
    organizationId: string,
    since: bigint,
    limit = 500,
  ): Promise<{
    currentRevision: bigint;
    events: {
      revision: bigint;
      kind: GatewayChangeEventKind;
      virtualKeyId: string | null;
      budgetId: string | null;
      modelProviderId: string | null;
      projectId: string | null;
    }[];
  }> {
    const events = await this.prisma.gatewayChangeEvent.findMany({
      where: { organizationId, revision: { gt: since } },
      orderBy: { revision: "asc" },
      take: limit,
      select: {
        revision: true,
        kind: true,
        virtualKeyId: true,
        budgetId: true,
        modelProviderId: true,
        projectId: true,
      },
    });
    const last = events.at(-1);
    const currentRevision = last?.revision ?? since;
    return { currentRevision, events };
  }

  async currentRevision(organizationId: string): Promise<bigint> {
    const last = await this.prisma.gatewayChangeEvent.findFirst({
      where: { organizationId },
      orderBy: { revision: "desc" },
      select: { revision: true },
    });
    return last?.revision ?? 0n;
  }

  async latestRevision(): Promise<bigint> {
    const rows = await this.prisma.$queryRaw<{ revision: bigint | null }[]>`
      SELECT MAX("revision") AS "revision" FROM "GatewayChangeEvent"
      ${skipTenantCheck({
        // The feed's head across organizations: the wake hint's baseline, no row leaves.
        SKIP_TENANT_CHECK: true,
      })}`;
    return rows[0]?.revision ?? 0n;
  }

  async headsAfter({
    after,
    limit,
  }: {
    after: bigint;
    limit: number;
  }): Promise<GatewayChangeHead[]> {
    return this.prisma.$queryRaw<GatewayChangeHead[]>`
      SELECT "organizationId", "revision" FROM "GatewayChangeEvent"
      WHERE "revision" > ${after}
      ORDER BY "revision" ASC
      LIMIT ${limit}
      ${skipTenantCheck({
        // Which organizations moved, read once for every waiting long-poll in this process;
        // only ids and revisions, and each waiter then reads its own organization's feed.
        SKIP_TENANT_CHECK: true,
      })}`;
  }
}

function jsonInput(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (value === undefined || value === null) return Prisma.JsonNull;
  return z.json().parse(value) as Prisma.InputJsonValue;
}
