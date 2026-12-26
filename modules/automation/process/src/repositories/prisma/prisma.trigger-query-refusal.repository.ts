import type { QueryRefusedPauseReason } from "@langwatch/automation-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { toDate } from "@langwatch/time";
import { z } from "zod";

import type { AutomationClock } from "../automation.repositories.ts";
import {
  TriggerQueryRefusalRepository,
  type FirstRefusal,
  type RefusalPause,
  type RefusedTriggerQuery,
} from "../trigger-query-refusal.repository.ts";
import { mapTriggerRow } from "./prisma.trigger.mapper.ts";

type TriggerQueryRefusalDatabase = Pick<PrismaClient, "trigger" | "$queryRaw" | "$executeRaw">;

const keptRowSchema = z.object({ queryRefusedAt: z.date() });

/** Raw SQL: the guard is the WHERE, which an updateMany under relationMode may drop. */
export class PrismaTriggerQueryRefusalRepository extends TriggerQueryRefusalRepository {
  private constructor(
    private readonly database: TriggerQueryRefusalDatabase,
    private readonly clock: AutomationClock,
  ) {
    super();
  }

  static create(
    database: TriggerQueryRefusalDatabase,
    clock: AutomationClock,
  ): PrismaTriggerQueryRefusalRepository {
    return new PrismaTriggerQueryRefusalRepository(database, clock);
  }

  async keepFirst(
    input: RefusedTriggerQuery & { at: number; readAt: number },
  ): Promise<FirstRefusal> {
    const { projectId, triggerId, query } = input;
    const [kept] = await this.database.$queryRaw<unknown[]>`
      UPDATE "Trigger"
      SET "queryRefusedAt" = COALESCE("queryRefusedAt", ${new Date(input.at)}::timestamptz)
      WHERE "id" = ${triggerId} AND "projectId" = ${projectId}
        AND "active" = true AND "deleted" = false
        AND "query" = ${query}
        AND "updatedAt" <= (${new Date(input.readAt)}::timestamptz AT TIME ZONE 'UTC')
      RETURNING "queryRefusedAt"
    `;
    if (kept !== undefined) {
      return { kind: "kept", firstAt: keptRowSchema.parse(kept).queryRefusedAt.getTime() };
    }
    const running = await this.database.trigger.findFirst({
      where: { id: triggerId, projectId, active: true, deleted: false },
      select: { id: true },
    });
    return { kind: running === null ? "stopped" : "edited" };
  }

  async pause(
    input: RefusedTriggerQuery & {
      firstAt: number;
      reason: QueryRefusedPauseReason;
      stoppedAt: number;
    },
  ): Promise<RefusalPause> {
    const { projectId, triggerId, query, reason } = input;
    const [paused] = await this.database.$queryRaw<unknown[]>`
      UPDATE "Trigger"
      SET "active" = false,
          "pausedReason" = ${reason},
          "pausedAt" = ${new Date(input.stoppedAt)}::timestamptz,
          "queryRefusedAt" = NULL,
          "updatedAt" = ${toDate(this.clock.now())}
      WHERE "id" = ${triggerId} AND "projectId" = ${projectId}
        AND "active" = true AND "deleted" = false
        AND "query" = ${query}
        AND "queryRefusedAt" = ${new Date(input.firstAt)}::timestamptz
      RETURNING *
    `;
    if (paused === undefined) return { kind: "overtaken" };
    return { kind: "paused", trigger: mapTriggerRow(paused) };
  }

  async clear({ projectId, triggerId, query }: RefusedTriggerQuery): Promise<void> {
    await this.database.$executeRaw`
      UPDATE "Trigger" SET "queryRefusedAt" = NULL
      WHERE "id" = ${triggerId} AND "projectId" = ${projectId}
        AND "query" = ${query}
        AND "queryRefusedAt" IS NOT NULL
    `;
  }
}
