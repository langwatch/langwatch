import { createHash } from "node:crypto";

import { skipTenantCheck } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { Temporal, toDate, type Instant } from "@langwatch/time";
import { z } from "zod";

import {
  ValueAlertIncidentRepository,
  type ValueAlertIncident,
  type ValueAlertReclaim,
  type ValueAlertResolution,
} from "../value-alert-incident.repository.ts";
import { PrismaGraphTriggerSentRepository } from "./prisma.graph-trigger-sent.repository.ts";

type ValueAlertIncidentDatabase = Pick<PrismaClient, "$queryRaw" | "$executeRaw" | "triggerSent">;

const idRowSchema = z.object({ id: z.string() });

const projectRowSchema = z.object({ projectId: z.string() });
const openRowSchema = z.object({
  id: z.string(),
  groupKey: z.string().nullable(),
  sendPendingAt: z.date().nullable(),
});
const resolvedRowSchema = z.object({ groupKey: z.string().nullable(), resolvedAt: z.date() });

/**
 * The incidents on TriggerSent: `openIncidentKey` makes one open incident per trigger and group,
 * and an ungrouped one keeps the graph alert's key, so a migrated alert continues its incident.
 */
export class PrismaValueAlertIncidentRepository extends ValueAlertIncidentRepository {
  private constructor(private readonly database: ValueAlertIncidentDatabase) {
    super();
  }

  static create(database: ValueAlertIncidentDatabase): PrismaValueAlertIncidentRepository {
    return new PrismaValueAlertIncidentRepository(database);
  }

  static incidentKey({ triggerId, groupKey }: { triggerId: string; groupKey: string }): string {
    const ungrouped = PrismaGraphTriggerSentRepository.graphAlertIncidentKey({ triggerId });
    if (groupKey === "") return ungrouped;
    const digest = createHash("sha256").update(groupKey).digest("hex").slice(0, 32);
    return `${ungrouped}:${digest}`;
  }

  /** An ALERT with a query holds a value query: its kind follows the query's shape on write. */
  async findProjectsWithValueAlerts(): Promise<string[]> {
    const rows = await this.database.$queryRaw<unknown[]>`
      SELECT DISTINCT "projectId"
      FROM "Trigger"
      WHERE "active" = true
        AND "deleted" = false
        AND "triggerKind" = 'ALERT'
        AND "query" IS NOT NULL
      ${skipTenantCheck({
        // Value alert sweep: the projects holding a value alert, across every project (worker)
        SKIP_TENANT_CHECK: true,
      })}
    `;
    return rows.map((row: unknown) => projectRowSchema.parse(row).projectId);
  }

  async findOpen(input: { projectId: string; triggerId: string }): Promise<ValueAlertIncident[]> {
    const rows = await this.database.triggerSent.findMany({
      where: {
        projectId: input.projectId,
        triggerId: input.triggerId,
        traceId: null,
        resolvedAt: null,
      },
      select: { id: true, groupKey: true, sendPendingAt: true },
    });
    return rows.map((row: unknown) => {
      const parsed = openRowSchema.parse(row);
      return {
        id: parsed.id,
        groupKey: parsed.groupKey ?? "",
        sendPendingAt:
          parsed.sendPendingAt &&
          Temporal.Instant.fromEpochMilliseconds(parsed.sendPendingAt.getTime()),
      };
    });
  }

  async findResolvedSince(input: {
    projectId: string;
    triggerId: string;
    since: Instant;
  }): Promise<ValueAlertResolution[]> {
    const rows = await this.database.triggerSent.findMany({
      where: {
        projectId: input.projectId,
        triggerId: input.triggerId,
        traceId: null,
        resolvedAt: { gte: toDate(input.since) },
      },
      select: { groupKey: true, resolvedAt: true },
    });
    return rows.map((row: unknown) => {
      const parsed = resolvedRowSchema.parse(row);
      return {
        groupKey: parsed.groupKey ?? "",
        resolvedAt: Temporal.Instant.fromEpochMilliseconds(parsed.resolvedAt.getTime()),
      };
    });
  }

  async findLastResolvedId(input: {
    projectId: string;
    triggerId: string;
    groupKey: string;
  }): Promise<string | null> {
    // A graph alert's incidents read as the ungrouped ones, with no group key stored.
    const group =
      input.groupKey === ""
        ? { OR: [{ groupKey: null }, { groupKey: "" }] }
        : { groupKey: input.groupKey };
    const row = await this.database.triggerSent.findFirst({
      where: {
        projectId: input.projectId,
        triggerId: input.triggerId,
        traceId: null,
        resolvedAt: { not: null },
        ...group,
      },
      orderBy: [{ resolvedAt: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    return row?.id ?? null;
  }

  async claimOpen(input: {
    projectId: string;
    triggerId: string;
    groupKey: string;
    sendPendingAt?: Instant;
  }): Promise<ValueAlertIncident | "already-claimed"> {
    const sendPendingAt = input.sendPendingAt ?? null;
    try {
      const row = await this.database.triggerSent.create({
        data: {
          projectId: input.projectId,
          triggerId: input.triggerId,
          traceId: null,
          customGraphId: null,
          resolvedAt: null,
          groupKey: input.groupKey,
          openIncidentKey: PrismaValueAlertIncidentRepository.incidentKey(input),
          sendPendingAt: sendPendingAt === null ? null : toDate(sendPendingAt),
        },
        select: { id: true },
      });
      return { id: row.id, groupKey: input.groupKey, sendPendingAt };
    } catch (error) {
      if ((error as { code?: unknown })?.code === "P2002") return "already-claimed";
      throw error;
    }
  }

  /** One conditional UPDATE, so two checks never both take over the same stale claim. */
  async reclaimStale(input: {
    projectId: string;
    triggerId: string;
    groupKey: string;
    staleBefore: Instant;
    now: Instant;
  }): Promise<ValueAlertReclaim> {
    const key = PrismaValueAlertIncidentRepository.incidentKey(input);
    const rows = await this.database.$queryRaw<unknown[]>`
      UPDATE "TriggerSent"
      SET "sendPendingAt" = ${toDate(input.now)}
      WHERE "projectId" = ${input.projectId}
        AND "openIncidentKey" = ${key}
        AND "sendPendingAt" < ${toDate(input.staleBefore)}
      RETURNING "id"
    `;
    const [row] = rows;
    if (row !== undefined) {
      return { id: idRowSchema.parse(row).id, groupKey: input.groupKey, sendPendingAt: input.now };
    }
    const open = await this.database.triggerSent.findFirst({
      where: { projectId: input.projectId, openIncidentKey: key },
      select: { sendPendingAt: true },
    });
    return open?.sendPendingAt ? "pending" : "sent";
  }

  /** Conditional on the claim instant, in raw SQL so the condition is never dropped. */
  async markSent(input: { id: string; projectId: string; claimedAt: Instant }): Promise<void> {
    await this.database.$executeRaw`
      UPDATE "TriggerSent"
      SET "sendPendingAt" = NULL
      WHERE "id" = ${input.id}
        AND "projectId" = ${input.projectId}
        AND "sendPendingAt" = ${toDate(input.claimedAt)}
    `;
  }

  async deleteOpenClaim(input: {
    id: string;
    projectId: string;
    claimedAt: Instant;
  }): Promise<void> {
    await this.database.$executeRaw`
      DELETE FROM "TriggerSent"
      WHERE "id" = ${input.id}
        AND "projectId" = ${input.projectId}
        AND "sendPendingAt" = ${toDate(input.claimedAt)}
    `;
  }

  async markResolved(input: { id: string; projectId: string; now: Instant }): Promise<void> {
    await this.database.triggerSent.update({
      where: { id: input.id, projectId: input.projectId },
      data: { resolvedAt: toDate(input.now), openIncidentKey: null },
    });
  }
}
