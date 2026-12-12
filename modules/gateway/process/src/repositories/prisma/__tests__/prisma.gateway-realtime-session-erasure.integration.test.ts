import type { PrismaClient } from "@langwatch/prisma-client/generated";
/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 * @see specs/ai-gateway/realtime-sessions.feature
 */
import { fromDate } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createGatewayTestPrismaConnection } from "../../../app/__tests__/gateway-prisma.fixture.ts";
import { GatewayRealtimeSessionErasureSweepService } from "../../../features/realtime-session/services/gateway-realtime-session-erasure-sweep.service.ts";
import { GatewaySpendErasureService } from "../../../services/gateway-spend-erasure.service.ts";
import { MemoryGatewaySpendEventsRepository } from "../../memory/memory.gateway-spend-events.repository.ts";
import { PrismaGatewayRealtimeSessionRepository } from "../prisma.gateway-realtime-session.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const connection = databaseUrl ? createGatewayTestPrismaConnection(databaseUrl) : null;
const prisma = connection?.client as PrismaClient;

const namespace = nanoid();
const projectId = `test-project-realtime-erasure-${namespace}`;
const otherProjectId = `test-project-realtime-erasure-other-${namespace}`;
const erasedTraceId = `test-trace-erased-${namespace}`;
const keptTraceId = `test-trace-kept-${namespace}`;
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-02T12:00:00.000Z");

type Status = "OPEN" | "EXPIRED" | "CLOSED";
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

function row({
  id,
  project = projectId,
  traceId = erasedTraceId,
  status = "CLOSED",
  mintedAt = NOW,
  closedAt = status === "OPEN" ? null : mintedAt,
}: {
  id: string;
  project?: string;
  traceId?: string | null;
  status?: Status;
  mintedAt?: Date;
  closedAt?: Date | null;
}) {
  return {
    id: `${id}-${namespace}`,
    projectId: project,
    organizationId: `test-org-${namespace}`,
    virtualKeyId: `test-vk-${namespace}`,
    modelProviderId: `test-provider-${namespace}`,
    vendor: "openai",
    model: "gpt-realtime",
    vendorConversationId: `conv-${id}-${namespace}`,
    traceId,
    status,
    mintedAt,
    closedAt,
    endUserId: `end-user-${namespace}`,
    vendorCostRaw: { said: "the caller's words" },
    reportedCostNanoUsd: 1200n,
    reportCount: 2,
  };
}

const idOf = (id: string) => `${id}-${namespace}`;

describe.skipIf(!databaseUrl)(
  "erasing a project's realtime sessions of traces deleted forever",
  () => {
    const sessions = PrismaGatewayRealtimeSessionRepository.create({ database: prisma });
    const input = { projectId, traceIds: [erasedTraceId] };

    beforeEach(async () => {
      await prisma.gatewayRealtimeSession.deleteMany({
        where: { projectId: { in: [projectId, otherProjectId] } },
      });
      await prisma.gatewayRealtimeSession.createMany({
        data: [
          row({ id: "session-closed" }),
          row({ id: "session-open", status: "OPEN" }),
          row({ id: "session-expired", status: "EXPIRED" }),
          row({ id: "session-kept", traceId: keptTraceId }),
          row({ id: "session-untraced", traceId: null }),
          row({ id: "session-other", project: otherProjectId }),
        ],
      });
    });

    afterAll(async () => {
      await prisma.gatewayRealtimeSessionReport.deleteMany({ where: { projectId } });
      await prisma.gatewayRealtimeSession.deleteMany({
        where: { projectId: { in: [projectId, otherProjectId] } },
      });
    });

    /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
    it("turns every erased session into a tombstone, deletes none, and a repeat changes nothing", async () => {
      await expect(sessions.eraseTraces(input)).resolves.toBe(3);
      await expect(sessions.eraseTraces(input)).resolves.toBe(0);

      const rows = await prisma.gatewayRealtimeSession.findMany({
        where: { projectId: { in: [projectId, otherProjectId] } },
        orderBy: { id: "asc" },
      });
      expect(rows).toHaveLength(6);
      const byId = new Map(rows.map((session) => [session.id, session]));
      for (const id of ["session-closed", "session-expired"]) {
        expect(byId.get(idOf(id))).toMatchObject({
          traceId: null,
          vendorCostRaw: null,
          endUserId: null,
          erasurePending: true,
          vendorConversationId: `conv-${id}-${namespace}`,
          reportedCostNanoUsd: 1200n,
          reportCount: 2,
        });
      }
      expect(byId.get(idOf("session-kept"))).toMatchObject({
        traceId: keptTraceId,
        erasurePending: false,
      });
      expect(byId.get(idOf("session-other"))).toMatchObject({
        traceId: erasedTraceId,
        erasurePending: false,
      });
    });

    /** @scenario "An erased session drops its end user once it settles" */
    it("keeps an open session's end user for its budget debit, and drops it once it settles", async () => {
      await sessions.eraseTraces(input);
      const open = await prisma.gatewayRealtimeSession.findUniqueOrThrow({
        where: { id: idOf("session-open") },
      });
      expect(open).toMatchObject({
        status: "OPEN",
        traceId: null,
        vendorCostRaw: null,
        erasurePending: true,
        endUserId: `end-user-${namespace}`,
      });

      await sessions.close({
        sessionId: idOf("session-open"),
        projectId,
        closedAt: fromDate(NOW),
        closeReason: "post-call report",
        settledCostNanoUsd: 300,
      });

      const settled = await prisma.gatewayRealtimeSession.findUniqueOrThrow({
        where: { id: idOf("session-open") },
      });
      expect(settled).toMatchObject({ status: "CLOSED", endUserId: null, erasurePending: true });
      const untouched = await prisma.gatewayRealtimeSession.findUniqueOrThrow({
        where: { id: idOf("session-kept") },
      });
      expect(untouched.endUserId).toBe(`end-user-${namespace}`);
    });

    describe("when the erasure sweep runs", () => {
      const sweep = () =>
        GatewayRealtimeSessionErasureSweepService.create({
          sessions,
          spend: GatewaySpendErasureService.create({
            rows: MemoryGatewaySpendEventsRepository.create(),
            foldCache: { evict: async () => {} },
          }),
          now: () => fromDate(NOW),
        }).sweep();
      const leftIds = async () =>
        (
          await prisma.gatewayRealtimeSession.findMany({
            where: { projectId },
            select: { id: true },
          })
        ).map((session) => session.id);

      /** @scenario "The erasure sweep deletes tombstones only past the late-report window" */
      it("deletes tombstones closed before the window and keeps the rest", async () => {
        await prisma.gatewayRealtimeSession.createMany({
          data: [
            row({ id: "old-tombstone", mintedAt: daysAgo(40), closedAt: daysAgo(31) }),
            row({ id: "late-closed-tombstone", mintedAt: daysAgo(40), closedAt: daysAgo(29) }),
            row({ id: "young-tombstone", mintedAt: daysAgo(29) }),
            row({ id: "old-not-erased", traceId: keptTraceId, mintedAt: daysAgo(40) }),
          ],
        });
        await sessions.eraseTraces(input);

        const { deleted } = await sweep();

        const ids = await leftIds();
        expect(ids).not.toContain(idOf("old-tombstone"));
        expect(ids).toEqual(
          expect.arrayContaining([
            idOf("late-closed-tombstone"),
            idOf("young-tombstone"),
            idOf("old-not-erased"),
          ]),
        );
        expect(deleted).toBeGreaterThanOrEqual(1);
      });

      /** @scenario The erasure sweep clears the end user from the spend of a call that closed later */
      it("finds the spend records of tombstones closed in the window, page by page", async () => {
        const closedHoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000);
        await prisma.gatewayRealtimeSession.createMany({
          data: [
            row({ id: "recent-a", closedAt: closedHoursAgo(2) }),
            row({ id: "recent-b", closedAt: closedHoursAgo(3) }),
            row({ id: "just-closed", closedAt: closedHoursAgo(0.5) }),
            row({ id: "recent-kept", traceId: keptTraceId, closedAt: closedHoursAgo(2) }),
          ],
        });
        await prisma.gatewayRealtimeSessionReport.create({
          data: {
            sessionId: idOf("recent-a"),
            reportKey: "response-1",
            projectId,
            model: "gpt-realtime",
            usage: {},
            costNanoUsd: 1n,
          },
        });
        await sessions.eraseTraces(input);
        const window = {
          closedFrom: fromDate(closedHoursAgo(72)),
          closedBefore: fromDate(closedHoursAgo(1)),
        };

        const found = await sessions.findErasedSpendRecords({ ...window, limit: 1_000 });
        const ours = found.filter((record) => record.projectId === projectId);
        const next = await sessions.findErasedSpendRecords({
          ...window,
          afterId: idOf("recent-a"),
          limit: 1,
        });

        expect(ours).toEqual(
          expect.arrayContaining([
            {
              sessionId: idOf("recent-a"),
              projectId,
              gatewayRequestIds: [idOf("recent-a"), `${idOf("recent-a")}.response-1`],
            },
            {
              sessionId: idOf("recent-b"),
              projectId,
              gatewayRequestIds: [idOf("recent-b")],
            },
          ]),
        );
        const ids = ours.map((record) => record.sessionId);
        expect(ids).not.toContain(idOf("just-closed"));
        expect(ids).not.toContain(idOf("recent-kept"));
        expect(next[0]!.sessionId > idOf("recent-a")).toBe(true);
      });

      /** @scenario "The erasure sweep deletes a tombstone that never settled" */
      it("deletes a tombstone still open 30 days after its mint, end user included", async () => {
        await prisma.gatewayRealtimeSession.createMany({
          data: [
            row({ id: "dead-open-tombstone", status: "OPEN", mintedAt: daysAgo(31) }),
            row({ id: "live-open-tombstone", status: "OPEN", mintedAt: daysAgo(29) }),
          ],
        });
        await sessions.eraseTraces(input);
        const dead = await prisma.gatewayRealtimeSession.findUniqueOrThrow({
          where: { id: idOf("dead-open-tombstone") },
        });
        expect(dead).toMatchObject({ status: "OPEN", endUserId: `end-user-${namespace}` });

        await sweep();

        const ids = await leftIds();
        expect(ids).not.toContain(idOf("dead-open-tombstone"));
        expect(ids).toContain(idOf("live-open-tombstone"));
      });
    });
  },
);
