import { skipTenantCheck } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nowInstant, Temporal, toDate, type Instant } from "@langwatch/time";

import {
  ERASED_ANSWER_ERROR,
  type WebhookRetentionRepository,
} from "../webhook-retention.repository.ts";

/** The client slice this repository uses: its statements are raw, by design. */
export type WebhookRetentionDatabase = Pick<PrismaClient, "$executeRaw">;

/**
 * Delivery-log retention, honored identically by both webhook channels.
 * ADR-040 §6 bounds the automations log at 30 days and the endpoints platform
 * adopted the same bound; one table now holds both, so there is one number.
 */
const WEBHOOK_DELIVERY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The two system-owned maintenance sweeps the delivery log needs, deliberately global and
 * deliberately raw, and one project's erasure of the answers it keeps.
 */
export class PrismaWebhookRetentionRepository implements WebhookRetentionRepository {
  private constructor(private readonly prisma: WebhookRetentionDatabase) {}

  static create({
    prisma,
  }: {
    prisma: WebhookRetentionDatabase;
  }): PrismaWebhookRetentionRepository {
    return new PrismaWebhookRetentionRepository(prisma);
  }

  /**
   * The one delivery-log prune. Deletes every attempt older than the retention
   * bound across both channels and returns the row count.
   */
  async pruneDeliveries({ now = nowInstant() }: { now?: Instant } = {}): Promise<number> {
    const before = toDate(now.subtract({ milliseconds: WEBHOOK_DELIVERY_RETENTION_MS }));
    return this.prisma.$executeRaw`
      DELETE FROM "WebhookEndpointDelivery"
      WHERE "firedAt" < ${before}
      ${skipTenantCheck({
        // Webhook delivery-log retention sweep (system-owned maintenance)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  /**
   * Drops idempotency receipts whose window has closed. Receipts expire lazily today: a key is
   * only re-examined when it is presented again, and a key that is never retried is never
   * revisited. That is correct for replay semantics and wrong for the table, which only grows.
   */
  async pruneExpiredIdempotencyReceipts({
    now = nowInstant(),
  }: { now?: Instant } = {}): Promise<number> {
    const cutoff = toDate(now);
    return this.prisma.$executeRaw`
      DELETE FROM "IdempotencyReceipt"
      WHERE "expiresAt" < ${cutoff}
      ${skipTenantCheck({
        // Idempotency receipt expiry sweep (system-owned maintenance)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  async clearAnswersNaming({
    organizationId,
    projectId,
    ids,
    firedAtFromMs,
  }: {
    organizationId: string;
    projectId: string;
    ids: readonly string[];
    firedAtFromMs: number;
  }): Promise<number> {
    if (ids.length === 0) return 0;
    const firedFrom = toDate(Temporal.Instant.fromEpochMilliseconds(firedAtFromMs));
    return this.prisma.$executeRaw`
      UPDATE "WebhookEndpointDelivery"
      SET "response" = NULL,
          "error" = COALESCE('HTTP ' || "responseStatus"::text, ${ERASED_ANSWER_ERROR})
      WHERE ("organizationId" = ${organizationId} OR "projectId" = ${projectId})
        AND "firedAt" >= ${firedFrom}
        AND ("response" IS NOT NULL OR "error" IS NOT NULL)
        AND EXISTS (
          SELECT 1
          FROM unnest(${[...ids]}::text[]) AS named(id)
          WHERE strpos("response"::text, named.id) > 0 OR strpos("error", named.id) > 0
        )
    `;
  }
}
