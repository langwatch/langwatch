/**
 * Which trail rows are unfinished, against the memory twin always and against Postgres when
 * `LANGWATCH_TEST_DATABASE_URL` names one.
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { Temporal } from "@langwatch/time";
import { afterAll, describe, expect, it } from "vitest";

import { MemoryStaffAccessEventRepository } from "../memory/memory.staff-access-event.repository.ts";
import { PrismaStaffAccessEventRepository } from "../prisma/prisma.staff-access-event.repository.ts";
import type {
  StaffAccessEventRepository,
  StaffAccessEventRow,
} from "../staff-access.repository.ts";

const RUN = randomUUID();
const AT = Temporal.Instant.from("2026-11-12T10:00:00Z");

function row(overrides: Partial<StaffAccessEventRow>): StaffAccessEventRow {
  return {
    id: `staffevent_${randomUUID()}`,
    requestId: `request_events_${RUN}`,
    at: AT,
    method: "POST",
    path: "/api/staff-access/functions/org.traces",
    operation: "staffAccess.callFunction",
    functionName: "org.traces",
    functionInput: "{}",
    rowCount: null,
    permissions: [],
    organizationId: null,
    projectId: null,
    status: null,
    errorCode: null,
    durationMs: null,
    ipAddress: null,
    userAgent: null,
    ...overrides,
  };
}

function contract(name: string, repository: () => StaffAccessEventRepository): void {
  describe(`given the ${name} trail`, () => {
    it("finds a session's unfinished rows of the functions named since a time", async () => {
      const events = repository();
      const requestId = `request_events_${randomUUID()}_${RUN}`;
      const open = row({ requestId });
      const finished = row({ requestId });
      const others = [
        finished,
        row({ requestId, functionName: "orgs.find" }),
        row({ requestId, at: AT.subtract({ minutes: 1 }) }),
        row({ requestId: `request_events_other_${RUN}` }),
      ];
      for (const one of [open, ...others]) await events.create(one);
      await events.finish({ id: finished.id, status: 200, errorCode: null, durationMs: 1 });

      const found = await events.findUnfinished({
        requestId,
        functionNames: ["org.traces", "platform.traces"],
        since: AT,
      });

      expect(found.map(({ id }) => id)).toEqual([open.id]);
    });
  });
}

contract("memory", () => MemoryStaffAccessEventRepository.create());

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("staff-access-event-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

describe.skipIf(!connection)("on Postgres", () => {
  afterAll(async () => {
    await connection?.client.staffAccessEvent.deleteMany({
      where: { requestId: { contains: RUN } },
    });
    await connection?.client.$disconnect();
  });

  contract("Postgres", () => {
    if (!connection) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
    return PrismaStaffAccessEventRepository.create(connection.client);
  });
});
