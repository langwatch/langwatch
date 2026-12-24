/**
 * @vitest-environment node
 * The outbox gate's probe gets a connection of its own, and only where a gate runs (ADR-279).
 * Spec: packages/eventing/specs/outbox-database-pressure.feature
 */
import { ClickHouseQueryClient, TenantGuard } from "@langwatch/clickhouse-client";
import { defineAggregate, definePipeline, EventSchema } from "@langwatch/eventing";
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { createTestLogger } from "@langwatch/test-harness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type * as datastoreMembers from "../datastore-members.ts";
import { buildEventing, outboxGateProbe } from "../eventing-members.ts";
import { PipelineParticipation } from "../pipeline-selection.ts";

const { opened, database } = vi.hoisted(() => ({
  opened: [] as {
    url: string;
    statements: number;
    hasSession: boolean;
    closed: boolean;
    endClose: () => void;
  }[],
  /** If a statement answers, how long opening its session takes, if a close awaits `endClose`. */
  database: { answers: true, connectMs: 0, holdsCloses: false },
}));
vi.mock("../datastore-members.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof datastoreMembers>()),
  buildPrisma: ({ config }: { config: { url: string } }) => {
    const connection = {
      url: config.url,
      statements: 0,
      hasSession: false,
      closed: false,
      endClose: (): void => undefined,
    };
    opened.push(connection);
    const client = new PrismaClient({ accelerateUrl: "prisma://localhost/test" });
    vi.spyOn(client, "$queryRaw").mockImplementation((() => {
      connection.statements += 1;
      if (!database.answers) return new Promise(() => undefined);
      if (connection.hasSession || database.connectMs === 0) return Promise.resolve([]);
      return new Promise<unknown[]>((resolve) =>
        setTimeout(() => {
          connection.hasSession = true;
          resolve([]);
        }, database.connectMs),
      );
    }) as never);
    return {
      value: client,
      close: () => {
        connection.closed = true;
        if (!database.holdsCloses) return Promise.resolve();
        return new Promise<void>((resolve) => (connection.endClose = resolve));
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

const happened = z.object({
  ...EventSchema.shape,
  type: z.literal("test.probe.happened"),
  data: z.object({}),
});

/** The consuming runtime with one process manager, whose first drain takes the gate's reading. */
function runtimeWithOneOutbox() {
  const refuse = () => Promise.reject(new Error("no event log runs here"));
  const built = buildEventing({
    config: PipelineParticipation.consumer().configure(settings("observe")),
    processName: "langwatch-worker",
    prisma: new PrismaClient({ accelerateUrl: "prisma://localhost/test" }),
    eventLog: {
      clickhouse: new ClickHouseQueryClient({
        tenantGuard: new TenantGuard(),
        driver: { execute: refuse, command: refuse, insert: refuse },
      }),
    },
    probeDatabase,
  });
  built.value.register(
    definePipeline({ name: "probe-pipeline", aggregate: defineAggregate({ type: "trace" }) })
      .withEvents([happened])
      .withProcessManager("probeProcess", (process) =>
        process
          .state(z.object({}), {})
          .keyBy(() => "one")
          .on(happened, (state) => ({ state })),
      )
      .build(),
  );
  return built;
}

beforeEach(() => {
  opened.length = 0;
  database.answers = true;
  database.connectMs = 0;
  database.holdsCloses = false;
});

afterEach(() => {
  vi.useRealTimers();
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

    /** @scenario "A probe that never answered is replaced only once its connection has closed" */
    it("rejects without opening another connection until the dropped one has closed", async () => {
      vi.useFakeTimers();
      const own = outboxGateProbe({ config, probeDatabase });
      await own?.probe();
      database.answers = false;
      database.holdsCloses = true;
      const unanswered = own?.probe().catch((error: unknown) => String(error));
      await vi.advanceTimersByTimeAsync(1_500);
      expect(await unanswered).toContain("no answer within 1500 ms");
      database.answers = true;

      for (let reading = 0; reading < 5; reading += 1) {
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(own?.probe()).rejects.toThrow("still closing");
      }
      expect(opened).toHaveLength(1);
      expect(opened[0]).toMatchObject({ closed: true, statements: 2 });

      opened[0]?.endClose();
      await vi.advanceTimersByTimeAsync(0);
      await own?.probe();
      expect(opened).toHaveLength(2);
    });

    describe("when the database takes three seconds to open a connection", () => {
      let own: ReturnType<typeof outboxGateProbe>;

      beforeEach(async () => {
        vi.useFakeTimers();
        database.connectMs = 3_000;
        own = outboxGateProbe({ config, probeDatabase });
        const first = own?.probe();
        await vi.advanceTimersByTimeAsync(3_000);
        await first;
      });

      /** @scenario "A probe connection that is slow to open is kept" */
      it("keeps the connection, and the next probes answer on it at once", async () => {
        await own?.probe();
        await own?.probe();

        expect(opened).toHaveLength(1);
        expect(opened[0]).toMatchObject({ closed: false, statements: 3 });
      });

      /** @scenario "A probe connection that is slow to open is kept" */
      it("keeps the client while it opens a session again after an idle spell", async () => {
        await vi.advanceTimersByTimeAsync(30_000);
        if (opened[0]) opened[0].hasSession = false;

        const afterIdle = own?.probe();
        await vi.advanceTimersByTimeAsync(3_000);
        await afterIdle;

        expect(opened).toHaveLength(1);
        expect(opened[0]?.closed).toBe(false);
      });
    });

    /** @scenario "A probe connection that never opens is given up after ten seconds" */
    it("gives up a connection that has not opened after ten seconds", async () => {
      vi.useFakeTimers();
      database.answers = false;
      const own = outboxGateProbe({ config, probeDatabase });

      const unopened = own?.probe().catch((error: unknown) => String(error));
      await vi.advanceTimersByTimeAsync(9_999);
      expect(opened[0]?.closed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      expect(await unopened).toContain("no answer within 10000 ms");
      expect(opened[0]?.closed).toBe(true);
    });

    it("has no probe of its own when no database is stated", () => {
      expect(outboxGateProbe({ config, probeDatabase: undefined })).toBeUndefined();
    });
  });

  describe("given a runtime whose own close fails", () => {
    /** @scenario "The gate's probe connection closes even when the runtime fails to close" */
    it("closes the probe's connection and passes the runtime's error on", async () => {
      const built = runtimeWithOneOutbox();
      await vi.waitFor(() => expect(opened[0]?.statements).toBe(1));
      const failure = new Error("the queue did not drain");
      const closeRuntime = built.value.close.bind(built.value);
      vi.spyOn(built.value, "close").mockImplementation(async () => {
        await closeRuntime();
        throw failure;
      });

      await expect(built.close?.()).rejects.toBe(failure);

      expect(opened[0]?.closed).toBe(true);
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
