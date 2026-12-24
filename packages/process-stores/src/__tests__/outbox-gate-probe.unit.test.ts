/**
 * @vitest-environment node
 * The outbox gate's probe gets a connection of its own, and only where a gate runs (ADR-279).
 * Spec: packages/eventing/specs/outbox-database-pressure.feature
 */
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { createTestLogger } from "@langwatch/test-harness";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as datastoreMembers from "../datastore-members.ts";
import { outboxGateProbe } from "../eventing-members.ts";
import { PipelineParticipation } from "../pipeline-selection.ts";

const { opened } = vi.hoisted(() => ({
  opened: [] as { url: string; statements: number; closed: boolean }[],
}));
vi.mock("../datastore-members.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof datastoreMembers>()),
  buildPrisma: ({ config }: { config: { url: string } }) => {
    const connection = { url: config.url, statements: 0, closed: false };
    opened.push(connection);
    const client = new PrismaClient({ accelerateUrl: "prisma://localhost/test" });
    vi.spyOn(client, "$queryRaw").mockImplementation((() => {
      connection.statements += 1;
      return Promise.resolve([]);
    }) as never);
    return {
      value: client,
      close: () => {
        connection.closed = true;
        return Promise.resolve();
      },
    };
  },
}));

const probeDatabase = {
  config: { url: "postgresql://langwatch@db.internal:5432/langwatch?connection_limit=10" },
  logger: createTestLogger().logger,
};
const settings = (mode: "off" | "observe" | "enforce") => ({
  defaultRetentionDays: 49,
  outboxDatabasePressure: { mode, floorMs: 2 },
});

beforeEach(() => {
  opened.length = 0;
});

describe("outboxGateProbe", () => {
  describe("given a role that runs process managers with the gate on", () => {
    const config = PipelineParticipation.consumer().configure(settings("enforce"));

    /** @scenario "The gate's probe opens one connection of its own" */
    it("opens nothing until the first reading, then one single-connection client", async () => {
      const own = outboxGateProbe({ config, probeDatabase });
      expect(opened).toEqual([]);

      await own?.probe();
      await own?.probe();

      expect(opened).toHaveLength(1);
      expect(new URL(opened[0]?.url ?? "").searchParams.get("connection_limit")).toBe("1");
      expect(opened[0]?.statements).toBe(2);
    });

    /** @scenario "The gate's probe connection closes with the runtime" */
    it("closes the connection it opened, and closes cleanly when it opened none", async () => {
      const unread = outboxGateProbe({ config, probeDatabase });
      await unread?.close();
      expect(opened).toEqual([]);

      const read = outboxGateProbe({ config, probeDatabase });
      await read?.probe();
      await read?.close();

      expect(opened[0]?.closed).toBe(true);
    });

    it("has no probe of its own when no database is stated", () => {
      expect(outboxGateProbe({ config, probeDatabase: undefined })).toBeUndefined();
    });
  });

  describe("given a role with no gate to run", () => {
    /** @scenario "A role with no gate opens no probe connection" */
    it.each([
      ["the gate off", PipelineParticipation.consumer().configure(settings("off"))],
      ["a producing role", PipelineParticipation.producer().configure(settings("enforce"))],
    ])("has no probe with %s", (_name, config) => {
      expect(outboxGateProbe({ config, probeDatabase })).toBeUndefined();
      expect(opened).toEqual([]);
    });
  });
});
