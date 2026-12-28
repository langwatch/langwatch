/**
 * @vitest-environment node
 * Two processes recording one look at the same instant, over a real database: the lock, the check
 * and the insert are one step, so the second finds the first one's row whatever its own row's id.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { randomUUID } from "node:crypto";

import { PrismaDriverAdapterService } from "@langwatch/prisma-client";
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { Temporal } from "@langwatch/time";
import { afterAll, describe, expect, it } from "vitest";

import { PrismaAuthzLookRecordRepository } from "../prisma.authz-look-record.repository.ts";

const DB_URL = process.env.DATABASE_URL ?? process.env.LANGWATCH_TEST_DATABASE_URL;
const ROUNDS = 10;

describe.skipIf(!DB_URL)("given one look recorded by two processes at once", () => {
  const connect = () =>
    new PrismaClient({
      adapter: PrismaDriverAdapterService.create().createOwnedAdapter(DB_URL ?? ""),
    });
  const processes = [connect(), connect()];
  const organizationId = `org_look_record_${randomUUID()}`;
  const at = Temporal.Instant.from("2026-12-23T09:00:00Z");
  const since = at.subtract({ minutes: 5 });

  afterAll(async () => {
    await processes[0]?.auditLog.deleteMany({ where: { organizationId } });
    await Promise.all(processes.map((prisma) => prisma.$disconnect()));
  });

  /** @scenario "PP18j Two processes recording one look at once write one row" */
  it("writes one row each time, though each process names its row after its own slot", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const key = `look-${randomUUID()}`;
      const ids = processes.map((_prisma, index) => `${key}-${index}`);

      const standing = await Promise.all(
        processes.map((prisma, index) =>
          PrismaAuthzLookRecordRepository.create({ prisma }).insertOnce({
            key,
            ids,
            since,
            row: {
              id: `${key}-${index}`,
              createdAt: at.add({ milliseconds: index }),
              userId: "user_adam",
              organizationId,
              action: "personal_project.view",
              metadata: { because: "admin" },
            },
          }),
        ),
      );

      const written = await processes[0]?.auditLog.findMany({
        where: { organizationId, id: { in: ids } },
      });
      expect(written).toHaveLength(1);
      expect(standing.map(String)).toEqual([String(standing[0]), String(standing[0])]);
    }
  });
});
