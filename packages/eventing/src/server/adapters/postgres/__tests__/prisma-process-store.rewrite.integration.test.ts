import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { createTestLogger } from "@langwatch/test-harness";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nanoid } from "nanoid";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { JsonValue } from "../../../../process-manager/json.ts";
import { PrismaProcessStore } from "../prisma-process-store.ts";

const databaseUrl = process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createTestLogger().logger,
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

/** Far ahead, so a lease another file takes across every process never sees these rows. */
const T0 = 4_000_000_000_000;

describe.skipIf(!databaseUrl)("PrismaProcessStore rewrites", () => {
  let store: PrismaProcessStore;
  let processName: string;

  beforeEach(() => {
    if (connection === null) throw new Error("DATABASE_URL is required for these tests");
    store = PrismaProcessStore.create({ database: connection.client });
    processName = `process-store-${nanoid(10)}`;
  });

  afterEach(async () => {
    if (connection === null) return;
    const where = { processName, projectId: { in: ["project-1", "project-2"] } };
    await cleanupTestRows(connection.client, [
      ["processManagerOutbox", where],
      ["processManagerInbox", where],
      ["processManagerInstance", where],
    ]);
  });

  const PATHS = [["items", "*", "data", "trace"], ["trace"]];

  function clear(value: JsonValue): JsonValue {
    return JSON.stringify(value).includes("person") ? { cleared: true } : value;
  }

  /** One instance with one intent, both naming `trace` in an array item after one that has none. */
  async function seed({
    processKey,
    projectId = "project-1",
    trace,
    now = T0 + 1_000,
  }: {
    processKey: string;
    projectId?: string;
    trace: string;
    now?: number;
  }): Promise<void> {
    await store.commit({
      ref: { processName, projectId, processKey },
      tenantId: projectId,
      sourceEventId: `${processKey}-event`,
      expectedRevision: 0,
      state: { trace, person: "person-1" },
      nextWakeAt: T0 + 9_000,
      messages: [
        {
          messageKey: `${processKey}-message`,
          intentType: "send",
          payload: { items: [{ data: {} }, { data: { trace, person: "person-1" } }] },
          traceCarrier: {},
        },
      ],
      now,
    });
  }

  async function kept({
    processKey,
    projectId = "project-1",
  }: {
    processKey: string;
    projectId?: string;
  }): Promise<{ state: unknown; payloads: JsonValue[] }> {
    const ref = { processName, projectId, processKey };
    const [instance, messages] = await Promise.all([
      store.findByRef({ ref }),
      store.findMessagesByRef({ ref }),
    ]);
    return { state: instance?.state, payloads: messages.map((message) => message.payload) };
  }

  const naming = (values: string[], writtenSince = 0) => ({
    processName,
    projectId: "project-1",
    rows: { paths: PATHS, values, writtenSince },
    rewrite: clear,
  });

  describe("when a project's rows naming one value are rewritten", () => {
    /** @scenario Only the rows that hold an erased value are rewritten */
    it("replaces those rows once and leaves the others", async () => {
      await seed({ processKey: "erased", trace: "trace-1" });
      await seed({ processKey: "kept", trace: "trace-2" });
      await seed({ processKey: "elsewhere", projectId: "project-2", trace: "trace-1" });
      const [sent] = await store.leaseDueMessages({
        now: T0 + 2_000,
        limit: 1,
        leaseDurationMs: 1_000,
        processNames: [processName],
      });
      if (!sent) throw new Error("nothing was leased");
      await store.markDispatched({ identity: sent, leaseToken: sent.leaseToken, now: T0 + 2_500 });
      const others = [
        await kept({ processKey: "kept" }),
        await kept({ processKey: "elsewhere", projectId: "project-2" }),
      ];

      const rewrite = naming(["trace-1", "trace-9"]);
      expect(await store.rewriteInstanceStates(rewrite)).toEqual({ rewritten: 1 });
      expect(await store.rewriteOutboxPayloads({ ...rewrite, now: T0 + 3_000 })).toEqual({
        rewritten: 1,
        leased: 0,
      });

      expect(await kept({ processKey: "erased" })).toEqual({
        state: { cleared: true },
        payloads: [{ cleared: true }],
      });
      expect([
        await kept({ processKey: "kept" }),
        await kept({ processKey: "elsewhere", projectId: "project-2" }),
      ]).toEqual(others);
      expect(await store.rewriteInstanceStates(rewrite)).toEqual({ rewritten: 0 });
      expect(await store.rewriteOutboxPayloads({ ...rewrite, now: T0 + 3_000 })).toEqual({
        rewritten: 0,
        leased: 0,
      });
    });

    it("skips rows written before the floor", async () => {
      await seed({ processKey: "old", trace: "trace-1", now: T0 + 1_000 });

      const rewrite = naming(["trace-1"], T0 + 1_001);
      expect(await store.rewriteInstanceStates(rewrite)).toEqual({ rewritten: 0 });
      expect(await store.rewriteOutboxPayloads({ ...rewrite, now: T0 + 3_000 })).toEqual({
        rewritten: 0,
        leased: 0,
      });
    });
  });

  describe("when the rows of named instances are rewritten", () => {
    it("selects them whatever they name", async () => {
      await seed({ processKey: "request-1", trace: "" });
      await seed({ processKey: "request-2", trace: "" });

      const rewrite = { ...naming([]), rows: { processKeys: ["request-1"] } };
      expect(await store.rewriteInstanceStates(rewrite)).toEqual({ rewritten: 1 });
      expect(await store.rewriteOutboxPayloads({ ...rewrite, now: T0 + 3_000 })).toEqual({
        rewritten: 1,
        leased: 0,
      });

      expect(await kept({ processKey: "request-1" })).toEqual({
        state: { cleared: true },
        payloads: [{ cleared: true }],
      });
      expect((await kept({ processKey: "request-2" })).state).toEqual({
        trace: "",
        person: "person-1",
      });
    });
  });

  describe("when a rewritten intent is being delivered", () => {
    /** @scenario A rewritten intent keeps its place in the queue */
    it("keeps its status, attempts and lease, and counts it", async () => {
      await seed({ processKey: "erased", trace: "trace-1" });
      const [leased] = await store.leaseDueMessages({
        now: T0 + 2_000,
        limit: 1,
        leaseDurationMs: 1_000,
        processNames: [processName],
      });

      expect(
        await store.rewriteOutboxPayloads({ ...naming(["trace-1"]), now: T0 + 2_500 }),
      ).toEqual({
        rewritten: 1,
        leased: 1,
      });

      const [message] = await store.findMessagesByRef({
        ref: { processName, projectId: "project-1", processKey: "erased" },
      });
      expect(message).toMatchObject({
        payload: { cleared: true },
        status: "pending",
        attempts: 1,
        leaseToken: leased?.leaseToken,
      });
    });
  });

  describe("when a state is rewritten between a worker's read and its commit", () => {
    /** @scenario A transition that read the old state cannot write it back */
    it("refuses the commit and keeps the due wake", async () => {
      await seed({ processKey: "erased", trace: "trace-1" });
      const ref = { processName, projectId: "project-1", processKey: "erased" };

      await store.rewriteInstanceStates(naming(["trace-1"]));
      const late = await store.commit({
        ref,
        tenantId: "project-1",
        sourceEventId: "late-event",
        expectedRevision: 1,
        state: { trace: "trace-1", person: "person-1" },
        nextWakeAt: null,
        messages: [],
        now: T0 + 3_000,
      });

      expect(late).toEqual({ outcome: "revisionConflict", actualRevision: 2 });
      expect(await store.findByRef({ ref })).toMatchObject({
        state: { cleared: true },
        nextWakeAt: T0 + 9_000,
        updatedAt: T0 + 1_000,
      });
    });
  });
});
