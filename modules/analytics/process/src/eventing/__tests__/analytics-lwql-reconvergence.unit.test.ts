import type { JsonValue } from "@langwatch/eventing";
import { intentAccessorOf } from "@langwatch/eventing/testing";
import type * as Observability from "@langwatch/observability";
/**
 * Spec: specs/lwql/api.feature, modules/analytics/specs/analytics-lwql-project-keys.feature,
 * modules/analytics/specs/analytics-lwql-access-model-answer.feature
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LwqlAppOwnedDrift } from "../../features/provisioning/services/langwatch-ql-self-provisioning.service.ts";
import type { LwqlUnconfirmedSinceRepository } from "../../repositories/langwatch-ql-unconfirmed-since.repository.ts";
import { MemoryLangWatchQLAccessModelAnswerRepository } from "../../repositories/memory/memory.langwatch-ql-access-model-answer.repository.ts";
import { MemoryLwqlKeyMapConflictRepository } from "../../repositories/memory/memory.langwatch-ql-key-map-conflict.repository.ts";
import {
  MEMORY_SHARED_ORIGIN,
  MemoryLangWatchQLPlacementRepository,
} from "../../repositories/memory/memory.langwatch-ql-placement.repository.ts";
import { MemoryLwqlUnconfirmedSinceRepository } from "../../repositories/memory/memory.langwatch-ql-unconfirmed-since.repository.ts";
import {
  collectionUnconfirmedError,
  LWQL_COLLECTION_UNCONFIRMED,
} from "../../rules/langwatch-ql-collection-probe.rules.ts";
import type { LwqlAccessModelOwner } from "../../rules/langwatch-ql-config-store.rules.ts";
import { LangWatchQLPlacementGateService } from "../../services/langwatch-ql-placement-gate.service.ts";
import {
  LWQL_RECONVERGENCE_PROCESS_NAME,
  LWQL_UNCONFIRMED_ALERT_AFTER_MS,
  LWQL_UNCONFIRMED_CLOCK_TIMEOUT_MS,
  runLwqlReconvergence,
} from "../analytics-lwql-reconvergence.intent.ts";
import { buildLwqlReconvergence } from "../analytics-lwql-reconvergence.pipeline.ts";
import {
  LWQL_KEY_MAP_REFILL_MS,
  LWQL_RECONVERGENCE_INITIAL_STATE,
  LWQL_RECONVERGENCE_INTERVAL_MS,
  type LwqlReconvergenceState,
  lwqlReconvergenceSchema,
  lwqlReconvergenceStateSchema,
  lwqlReconvergenceWake,
} from "../analytics-lwql-reconvergence.process.ts";

const { logCalls } = vi.hoisted(() => ({
  logCalls: [] as { level: string; fields: unknown; message: unknown }[],
}));
vi.mock("@langwatch/observability", async (importActual) => {
  const actual = await importActual<typeof Observability>();
  const at =
    (level: string) =>
    (...args: unknown[]) => {
      logCalls.push({ level, fields: args.length > 1 ? args[0] : undefined, message: args.at(-1) });
    };
  return {
    ...actual,
    createLogger: () => ({
      info: at("info"),
      warn: at("warn"),
      error: at("error"),
      debug: at("debug"),
    }),
  };
});

const ALERT = "lwql provisioning failed creating ClickHouse objects";
const POSTGRES_ALERT = "lwql provisioning failed creating PostgreSQL objects";
const HOUR = 60 * 60_000;
const FIRST_SLOT = 1_700_000_000_000;
const healthy: LwqlAppOwnedDrift = { clickHouse: [], postgres: [], isKeyMapMissing: false };
const wakeOnce = { fillKeyMap: false };

function wake(state: LwqlReconvergenceState, at: number) {
  const reconverge = vi.fn((messageKey: string, payload: JsonValue) => ({
    messageKey,
    intentType: "reconverge",
    payload,
  }));
  const evolution = lwqlReconvergenceWake(state, {
    at,
    now: at,
    key: LWQL_RECONVERGENCE_PROCESS_NAME,
    projectId: "__global__",
    intent: intentAccessorOf({ reconverge }),
  });
  return { evolution, reconverge };
}

/** A ClickHouse whose objects a converge creates only once the named collection is mounted. */
function clickHouseWorld({ missing }: { missing: string[] }) {
  const world = {
    missing: new Set(missing),
    collectionMounted: false,
    ddlRuns: 0,
    async findDrift(): Promise<LwqlAppOwnedDrift> {
      const objects = [...world.missing];
      return {
        clickHouse: objects,
        postgres: [],
        isKeyMapMissing: objects.includes("api_key_tenants"),
      };
    },
    async convergeAppOwned(): Promise<void> {
      world.ddlRuns += 1;
      if (!world.collectionMounted) {
        throw Object.assign(new Error("Code: 669. DB::Exception: There is no named collection"), {
          code: "669",
          type: "NAMED_COLLECTION_DOESNT_EXIST",
        });
      }
      world.missing.clear();
    },
  };
  return world;
}

/** One worker's check over the world: nothing it holds is shared with any other worker. */
function workerOver(
  world: ReturnType<typeof clickHouseWorld>,
  overrides: Partial<Parameters<typeof runLwqlReconvergence>[0]> = {},
) {
  const converge = vi.fn(() => Promise.resolve());
  const fillKeyMap = vi.fn(() => Promise.resolve());
  const check = runLwqlReconvergence({
    probe: () => Promise.resolve("config_store"),
    refreshAnswer: () => Promise.resolve(),
    keepReaderProfile: () => Promise.resolve(),
    converge,
    findDrift: () => world.findDrift(),
    convergeAppOwned: () => world.convergeAppOwned(),
    fillKeyMap,
    unconfirmedSince: MemoryLwqlUnconfirmedSinceRepository.create(),
    ...overrides,
  });
  return { check, converge, fillKeyMap };
}

const staleEngineTable: LwqlAppOwnedDrift = { ...healthy, clickHouse: ["annotations_pg"] };

function unconfirmed(): Error {
  return collectionUnconfirmedError({
    read: "collection",
    engineTables: 1,
    cause: Object.assign(new Error("Code: 614. DB::Exception: connection failed"), {
      code: "614",
    }),
  });
}

/** PostgreSQL refusing a converge as a role without CREATEROLE does. */
function postgresRefusal(): Error {
  return Object.assign(new Error("permission denied"), { code: "P2010", meta: { code: "42501" } });
}

/**
 * `workers` fresh workers sharing one clock, taking the slots' checks in turn; with
 * `postgresRefuses`, every check also finds a PostgreSQL gap whose converge is refused.
 */
function fleet({
  workers,
  postgresRefuses = false,
}: {
  workers: number;
  postgresRefuses?: boolean;
}) {
  const world = { now: FIRST_SLOT, converged: false };
  const unconfirmedSince = MemoryLwqlUnconfirmedSinceRepository.create();
  const postgres = postgresRefuses
    ? [{ kind: "shared" as const, view: "lwql_agents", absent: true }]
    : [];
  const checks = Array.from({ length: workers }, () =>
    runLwqlReconvergence({
      probe: () => Promise.resolve("config_store"),
      refreshAnswer: () => Promise.resolve(),
      keepReaderProfile: () => Promise.resolve(),
      converge: () => Promise.resolve(),
      findDrift: async () => (world.converged ? healthy : { ...staleEngineTable, postgres }),
      convergeAppOwned: (half) =>
        Promise.reject(half.clickHouse.length === 0 ? postgresRefusal() : unconfirmed()),
      fillKeyMap: () => Promise.resolve(),
      unconfirmedSince,
      now: () => world.now,
    }),
  );
  /** The error-level messages of the next slot's check. */
  const alertsOfNextCheck = async () => {
    const slot = (world.now - FIRST_SLOT) / LWQL_RECONVERGENCE_INTERVAL_MS;
    logCalls.length = 0;
    await checks[slot % workers]?.(wakeOnce);
    world.now += LWQL_RECONVERGENCE_INTERVAL_MS;
    return logCalls.filter((call) => call.level === "error").map((call) => call.message);
  };
  return { world, alertsOfNextCheck };
}

/** A clock whose calls never answer. */
function silentRedis(): LwqlUnconfirmedSinceRepository {
  return Object.assign(MemoryLwqlUnconfirmedSinceRepository.create(), {
    mark: () => new Promise<number>(() => undefined),
    clear: () => new Promise<void>(() => undefined),
  });
}

/** One check over `drift` and a clock that never answers, run on fake timers. */
async function checkWithSilentRedis(drift: LwqlAppOwnedDrift, convergeFails: boolean) {
  vi.useFakeTimers();
  try {
    const done = runLwqlReconvergence({
      probe: () => Promise.resolve("config_store"),
      refreshAnswer: () => Promise.resolve(),
      keepReaderProfile: () => Promise.resolve(),
      converge: () => Promise.resolve(),
      findDrift: () => Promise.resolve(drift),
      convergeAppOwned: () => (convergeFails ? Promise.reject(unconfirmed()) : Promise.resolve()),
      fillKeyMap: () => Promise.resolve(),
      unconfirmedSince: silentRedis(),
      now: () => FIRST_SLOT,
    })(wakeOnce);
    let settled = false;
    void done.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(LWQL_UNCONFIRMED_CLOCK_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await done;
  } finally {
    vi.useRealTimers();
  }
}

beforeEach(() => {
  logCalls.length = 0;
});

describe("given the reconvergence check's schedule", () => {
  describe("when the fleet's one scheduled wake fires, slot after slot", () => {
    /** @scenario "The reconvergence check runs every 5 minutes with no end and no per-worker state" */
    it("asks for exactly one check per slot for a whole week, never giving up", () => {
      let state = LWQL_RECONVERGENCE_INITIAL_STATE;
      const keys = new Set<string>();
      const slots = (7 * 24 * 60 * 60_000) / LWQL_RECONVERGENCE_INTERVAL_MS;
      for (let slot = 0; slot < slots; slot++) {
        const at = FIRST_SLOT + slot * LWQL_RECONVERGENCE_INTERVAL_MS;
        const next = wake(state, at);
        expect(next.reconverge).toHaveBeenCalledTimes(1);
        keys.add(next.reconverge.mock.calls[0]?.[0] ?? "");
        state = next.evolution.state;
      }
      expect(keys.size).toBe(slots);
    });

    /** @scenario "The reconvergence check runs every 5 minutes with no end and no per-worker state" */
    it("gives two workers waking the same slot the same message key, so the outbox keeps one", () => {
      const a = wake(LWQL_RECONVERGENCE_INITIAL_STATE, FIRST_SLOT);
      const b = wake(LWQL_RECONVERGENCE_INITIAL_STATE, FIRST_SLOT);
      expect(a.reconverge.mock.calls[0]?.[0]).toBe(b.reconverge.mock.calls[0]?.[0]);
    });

    it("reads the state and payload the earlier boot-scoped watch stored", () => {
      const stored = { bootedAt: 1, nextAt: 2, delayMs: 5_000, elapsedMs: 0, gaveUp: true };
      expect(lwqlReconvergenceStateSchema.parse(stored)).toEqual({ keyMapFillAskedAt: null });
      expect(
        lwqlReconvergenceSchema.parse({ scheduledFor: 1, final: true, fillKeyMap: true }),
      ).toEqual({ scheduledFor: 1, fillKeyMap: true });
    });
  });

  describe("when deciding which checks also fill the key map", () => {
    /** @scenario "The reconvergence check fills the key-map rows a project lacks" */
    it("asks the first check and the first check a day after the last fill, and no other", () => {
      const fills: boolean[] = [];
      let state = LWQL_RECONVERGENCE_INITIAL_STATE;
      const slots = (LWQL_KEY_MAP_REFILL_MS / LWQL_RECONVERGENCE_INTERVAL_MS) * 2 + 1;
      for (let slot = 0; slot < slots; slot++) {
        const next = wake(state, FIRST_SLOT + slot * LWQL_RECONVERGENCE_INTERVAL_MS);
        fills.push(lwqlReconvergenceSchema.parse(next.reconverge.mock.calls[0]?.[1]).fillKeyMap);
        state = next.evolution.state;
      }
      const filledAt = fills.flatMap((fill, slot) => (fill ? [slot] : []));
      const perDay = LWQL_KEY_MAP_REFILL_MS / LWQL_RECONVERGENCE_INTERVAL_MS;
      expect(filledAt).toEqual([0, perDay, perDay * 2]);
    });
  });
});

describe("given a check over the app-owned objects", () => {
  describe("when every app-owned object is in place", () => {
    /** @scenario "The reconvergence check converges nothing while every app-owned LangWatchQL object is in place" */
    it("runs no DDL and converges nothing", async () => {
      const world = clickHouseWorld({ missing: [] });
      const convergeAppOwned = vi.fn(() => Promise.resolve());
      const { check, converge } = workerOver(world, { convergeAppOwned });

      for (let checks = 0; checks < 3; checks++) await check(wakeOnce);

      expect(convergeAppOwned).not.toHaveBeenCalled();
      expect(converge).not.toHaveBeenCalled();
      expect(world.ddlRuns).toBe(0);
    });
  });

  describe("when an engine table is missing", () => {
    /** @scenario "The reconvergence check converges the app-owned LangWatchQL objects it finds missing" */
    it("converges with the drift it read and leaves the access model to the config store", async () => {
      const drift: LwqlAppOwnedDrift = {
        clickHouse: ["agents_pg"],
        postgres: [],
        isKeyMapMissing: false,
      };
      const convergeAppOwned = vi.fn((_drift: LwqlAppOwnedDrift) => Promise.resolve());
      const converge = vi.fn(() => Promise.resolve());
      await runLwqlReconvergence({
        probe: () => Promise.resolve("config_store"),
        refreshAnswer: () => Promise.resolve(),
        keepReaderProfile: () => Promise.resolve(),
        converge,
        findDrift: () => Promise.resolve(drift),
        convergeAppOwned,
        fillKeyMap: () => Promise.resolve(),
        unconfirmedSince: MemoryLwqlUnconfirmedSinceRepository.create(),
      })(wakeOnce);

      expect(convergeAppOwned).toHaveBeenCalledWith(drift);
      expect(converge).not.toHaveBeenCalled();
    });

    /** @scenario "The reconvergence check converges the app-owned LangWatchQL objects it finds missing" */
    it("converges nothing when ClickHouse cannot be read, and checks again next time", async () => {
      const convergeAppOwned = vi.fn(() => Promise.resolve());
      await runLwqlReconvergence({
        probe: () => Promise.resolve("config_store"),
        refreshAnswer: () => Promise.resolve(),
        keepReaderProfile: () => Promise.resolve(),
        converge: () => Promise.resolve(),
        findDrift: () => Promise.reject(new Error("ECONNREFUSED")),
        convergeAppOwned,
        fillKeyMap: () => Promise.resolve(),
        unconfirmedSince: MemoryLwqlUnconfirmedSinceRepository.create(),
      })(wakeOnce);

      expect(convergeAppOwned).not.toHaveBeenCalled();
      expect(logCalls.map((call) => call.level)).not.toContain("error");
    });
  });

  describe("when the named collection is absent for a while and then mounted", () => {
    /** @scenario "The reconvergence check runs every 5 minutes with no end and no per-worker state" */
    it("converges on whichever worker checks after it appears, with no state between workers", async () => {
      const world = clickHouseWorld({ missing: ["agents_pg", "agents"] });
      const workers = [workerOver(world), workerOver(world), workerOver(world)];

      for (const worker of workers.slice(0, 2)) await worker.check(wakeOnce);
      expect(world.missing.size).toBe(2);

      world.collectionMounted = true;
      await workers[2]?.check(wakeOnce);
      expect(world.missing.size).toBe(0);

      const runsBefore = world.ddlRuns;
      for (const worker of workers) await worker.check(wakeOnce);
      expect(world.ddlRuns).toBe(runsBefore);
    });

    /** @scenario "A failed converge is retried by the next check and alerts once per change of failure" */
    it("logs the alert at error on the first failure and on a change, and warns while it repeats", async () => {
      const world = clickHouseWorld({ missing: ["agents_pg"] });
      const { check } = workerOver(world);
      const alerts = () => logCalls.filter((call) => call.level === "error");

      for (let checks = 0; checks < 4; checks++) {
        await expect(check(wakeOnce)).resolves.toBeUndefined();
      }
      expect(alerts().map((call) => call.message)).toEqual([ALERT]);
      expect(logCalls.filter((call) => call.level === "warn").length).toBeGreaterThanOrEqual(3);

      world.convergeAppOwned = () => Promise.reject(new Error("Timeout error."));
      await check(wakeOnce);
      expect(alerts()).toHaveLength(2);
    });

    /** @scenario "A failed converge is retried by the next check and alerts once per change of failure" */
    it("carries a stable error_signature on the alert line", async () => {
      const { check } = workerOver(clickHouseWorld({ missing: ["agents_pg"] }));
      await check(wakeOnce);

      expect(logCalls.find((call) => call.level === "error")).toMatchObject({
        message: ALERT,
        fields: {
          error_signature: "669:NAMED_COLLECTION_DOESNT_EXIST:NAMED_COLLECTION_DOESNT_EXIST",
        },
      });
    });

    /** @scenario "A failed converge is retried by the next check and alerts once per change of failure" */
    it("alerts again on a failure after a check that found nothing to converge", async () => {
      const world = clickHouseWorld({ missing: ["agents_pg"] });
      const { check } = workerOver(world);
      const alerts = () => logCalls.filter((call) => call.level === "error");

      await check(wakeOnce);
      const missing = [...world.missing];
      world.missing.clear();
      await check(wakeOnce);
      for (const name of missing) world.missing.add(name);
      await check(wakeOnce);

      expect(alerts()).toHaveLength(2);
    });

    /** @scenario "A failed converge is retried by the next check and alerts once per change of failure" */
    it("alerts again when the same failure has gone an hour without an error-level line", async () => {
      let now = FIRST_SLOT;
      const { check } = workerOver(clickHouseWorld({ missing: ["agents_pg"] }), {
        now: () => now,
      });
      const alerts = () => logCalls.filter((call) => call.level === "error");

      for (; now < FIRST_SLOT + HOUR; now += LWQL_RECONVERGENCE_INTERVAL_MS) await check(wakeOnce);
      expect(alerts()).toHaveLength(1);

      await check(wakeOnce);
      expect(alerts()).toHaveLength(2);
    });
  });

  describe("when checks keep leaving engine tables on their old credentials", () => {
    /** @scenario "A collection that stays unconfirmed alerts 15 minutes after the first failed check" */
    it.each([1, 3, 12])(
      "warns until 15 minutes after the first failed check, then alerts, across %i workers",
      async (workers) => {
        const { world, alertsOfNextCheck } = fleet({ workers });
        const quiet = LWQL_UNCONFIRMED_ALERT_AFTER_MS / LWQL_RECONVERGENCE_INTERVAL_MS;

        for (let slot = 0; slot < quiet; slot++) {
          expect(await alertsOfNextCheck()).toEqual([]);
          expect(logCalls).toContainEqual(expect.objectContaining({ level: "warn" }));
        }
        expect(world.now - FIRST_SLOT).toBe(LWQL_UNCONFIRMED_ALERT_AFTER_MS);
        expect(await alertsOfNextCheck()).toEqual([ALERT]);
        expect(logCalls).toContainEqual(
          expect.objectContaining({
            level: "error",
            fields: expect.objectContaining({
              error_signature: `614:${LWQL_COLLECTION_UNCONFIRMED}:${LWQL_COLLECTION_UNCONFIRMED}`,
            }),
          }),
        );
      },
    );

    /** @scenario "A collection that stays unconfirmed alerts 15 minutes after the first failed check" */
    it("repeats the alert hourly while it holds", async () => {
      const { world, alertsOfNextCheck } = fleet({ workers: 1 });
      const alerted: unknown[] = [];

      while (world.now < FIRST_SLOT + LWQL_UNCONFIRMED_ALERT_AFTER_MS + HOUR + HOUR / 2) {
        alerted.push(...(await alertsOfNextCheck()));
      }

      expect(alerted).toEqual([ALERT, ALERT]);
    });

    /** @scenario "A collection that stays unconfirmed alerts 15 minutes after the first failed check" */
    it("starts the clock again after a check converges the tables", async () => {
      const { world, alertsOfNextCheck } = fleet({ workers: 2 });

      for (let slot = 0; slot < 3; slot++) await alertsOfNextCheck();
      world.converged = true;
      await alertsOfNextCheck();
      world.converged = false;

      for (let slot = 0; slot < 3; slot++) expect(await alertsOfNextCheck()).toEqual([]);
      expect(await alertsOfNextCheck()).toEqual([ALERT]);
    });

    /** @scenario "A collection that stays unconfirmed alerts 15 minutes after the first failed check" */
    it("alerts 15 minutes after the first failed check while PostgreSQL fails every check too", async () => {
      const { alertsOfNextCheck } = fleet({ workers: 1, postgresRefuses: true });
      const quiet = LWQL_UNCONFIRMED_ALERT_AFTER_MS / LWQL_RECONVERGENCE_INTERVAL_MS;

      for (let slot = 0; slot < quiet; slot++) {
        expect(await alertsOfNextCheck()).not.toContain(ALERT);
      }
      expect(await alertsOfNextCheck()).toContain(ALERT);
    });

    describe("when Redis does not answer, as its offline queue does while it is down", () => {
      /** @scenario "A collection that stays unconfirmed alerts 15 minutes after the first failed check" */
      it("gives up on reading the clock after the timeout and alerts at once", async () => {
        await checkWithSilentRedis(staleEngineTable, true);

        expect(
          logCalls.filter((call) => call.level === "error").map((call) => call.message),
        ).toEqual([ALERT]);
      });

      /** @scenario "A collection that stays unconfirmed alerts 15 minutes after the first failed check" */
      it("gives up on clearing the clock after the timeout and ends the check without an alert", async () => {
        await checkWithSilentRedis(staleEngineTable, false);

        expect(logCalls.filter((call) => call.level === "error")).toEqual([]);
        expect(logCalls).toContainEqual(
          expect.objectContaining({
            level: "warn",
            message: "lwql could not clear the unconfirmed-collection clock",
          }),
        );
      });
    });
  });

  describe("when PostgreSQL refuses its half", () => {
    const refusal = () =>
      Object.assign(new Error("permission denied"), { code: "P2010", meta: { code: "42501" } });
    const gap = { kind: "shared" as const, view: "lwql_agents", absent: true };

    /** @scenario "A failed converge is retried by the next check and alerts once per change of failure" */
    it("alerts with the PostgreSQL message and its SQLSTATE, and still converges ClickHouse", async () => {
      const drift: LwqlAppOwnedDrift = {
        clickHouse: ["agents_pg"],
        postgres: [gap],
        isKeyMapMissing: false,
      };
      const converged: LwqlAppOwnedDrift[] = [];
      await runLwqlReconvergence({
        probe: () => Promise.resolve("config_store"),
        refreshAnswer: () => Promise.resolve(),
        keepReaderProfile: () => Promise.resolve(),
        converge: () => Promise.resolve(),
        findDrift: () => Promise.resolve(drift),
        convergeAppOwned: async (half) => {
          if (half.clickHouse.length === 0) throw refusal();
          converged.push(half);
        },
        fillKeyMap: () => Promise.resolve(),
        unconfirmedSince: MemoryLwqlUnconfirmedSinceRepository.create(),
      })(wakeOnce);

      expect(logCalls.filter((call) => call.level === "error")).toEqual([
        expect.objectContaining({
          message: POSTGRES_ALERT,
          fields: expect.objectContaining({
            error_signature: "P2010:42501:Error",
            code: "P2010",
            sqlState: "42501",
          }),
        }),
      ]);
      expect(converged).toEqual([
        { clickHouse: ["agents_pg"], postgres: [], isKeyMapMissing: false },
      ]);
    });

    /** @scenario "A failed converge is retried by the next check and alerts once per change of failure" */
    it("neither converges nor clears the alert while PostgreSQL cannot be read", async () => {
      const reads: LwqlAppOwnedDrift["postgres"][] = [[gap], "unknown", [gap]];
      const convergeAppOwned = vi.fn((_half: LwqlAppOwnedDrift) => Promise.reject(refusal()));
      const check = runLwqlReconvergence({
        probe: () => Promise.resolve("config_store"),
        refreshAnswer: () => Promise.resolve(),
        keepReaderProfile: () => Promise.resolve(),
        converge: () => Promise.resolve(),
        findDrift: () =>
          Promise.resolve({
            clickHouse: [],
            postgres: reads.shift() ?? [],
            isKeyMapMissing: false,
          }),
        convergeAppOwned,
        fillKeyMap: () => Promise.resolve(),
        unconfirmedSince: MemoryLwqlUnconfirmedSinceRepository.create(),
      });

      for (let checks = 0; checks < 3; checks++) await check(wakeOnce);

      expect(convergeAppOwned).toHaveBeenCalledTimes(2);
      expect(logCalls.filter((call) => call.level === "error")).toHaveLength(1);
    });
  });

  describe("when the scoped-reader group's schema is absent", () => {
    /** @scenario "Scoped copies exist only where the scoped-reader group does" */
    it("names the absent schema by its kind in the drift sample, beside each view it names", async () => {
      const drift: LwqlAppOwnedDrift = {
        clickHouse: [],
        postgres: [
          { kind: "scoped-schema-absent" },
          { kind: "shared", view: "lwql_agents", absent: true },
        ],
        isKeyMapMissing: false,
      };
      await runLwqlReconvergence({
        probe: () => Promise.resolve("config_store"),
        converge: () => Promise.resolve(),
        findDrift: () => Promise.resolve(drift),
        convergeAppOwned: () => Promise.resolve(),
        fillKeyMap: () => Promise.resolve(),
        refreshAnswer: () => Promise.resolve(),
        keepReaderProfile: () => Promise.resolve(),
        unconfirmedSince: MemoryLwqlUnconfirmedSinceRepository.create(),
      })(wakeOnce);

      expect(logCalls).toContainEqual({
        level: "info",
        fields: {
          clickHouseObjects: 0,
          postgresViews: 2,
          sample: ["scoped-schema-absent", "lwql_agents"],
        },
        message: "lwql reconvergence check found app-owned objects to converge",
      });
    });
  });

  describe("when the key map itself is missing", () => {
    /** @scenario "The reconvergence check fills the key-map rows a project lacks" */
    it("fills only once a converge has repaired it, then on the next asked-for fill", async () => {
      const world = clickHouseWorld({ missing: ["api_key_tenants"] });
      const { check, fillKeyMap } = workerOver(world);

      await check({ fillKeyMap: true });
      expect(fillKeyMap).not.toHaveBeenCalled();

      world.collectionMounted = true;
      await check(wakeOnce);
      expect(fillKeyMap).toHaveBeenCalledTimes(1);

      await check(wakeOnce);
      expect(fillKeyMap).toHaveBeenCalledTimes(1);
      await check({ fillKeyMap: true });
      expect(fillKeyMap).toHaveBeenCalledTimes(2);
    });

    /** @scenario "The reconvergence check fills the key-map rows a project lacks" */
    it("fills in the same check when its converge rebuilt the key map but another object failed", async () => {
      const missing = new Set(["api_key_tenants", "agents_pg"]);
      const { check, fillKeyMap } = workerOver(clickHouseWorld({ missing: [] }), {
        findDrift: async () => ({
          clickHouse: [...missing],
          postgres: [],
          isKeyMapMissing: missing.has("api_key_tenants"),
        }),
        convergeAppOwned: async () => {
          missing.delete("api_key_tenants");
          throw new Error("Code: 614. DB::Exception: connection failed");
        },
      });

      await check(wakeOnce);

      expect(fillKeyMap).toHaveBeenCalledTimes(1);
    });

    /** @scenario "The reconvergence check fills the key-map rows a project lacks" */
    it("still probes when the fill fails, then fails the check so the outbox delivers it again", async () => {
      const probe = vi.fn(() => Promise.resolve<LwqlAccessModelOwner>("sql_store"));
      const refused = new Error("ECONNREFUSED");
      const check = runLwqlReconvergence({
        probe,
        refreshAnswer: () => Promise.resolve(),
        keepReaderProfile: () => Promise.resolve(),
        converge: () => Promise.resolve(),
        findDrift: () => Promise.resolve(healthy),
        convergeAppOwned: () => Promise.resolve(),
        fillKeyMap: () => Promise.reject(refused),
        unconfirmedSince: MemoryLwqlUnconfirmedSinceRepository.create(),
      });

      await expect(check({ fillKeyMap: true })).rejects.toMatchObject({ cause: refused });
      expect(probe).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the outbox delivers a check again after its fill failed", () => {
    function redelivered(fillKeyMap: () => Promise<unknown>) {
      const deps = {
        probe: vi.fn(() => Promise.resolve<LwqlAccessModelOwner>("none")),
        refreshAnswer: vi.fn(() => Promise.resolve()),
        keepReaderProfile: () => Promise.resolve(),
        converge: vi.fn(() => Promise.resolve()),
        findDrift: vi.fn(() =>
          Promise.resolve<LwqlAppOwnedDrift>({
            clickHouse: ["agents_pg"],
            postgres: [],
            isKeyMapMissing: false,
          }),
        ),
        convergeAppOwned: vi.fn(() => Promise.resolve()),
        fillKeyMap: vi.fn(fillKeyMap),
        unconfirmedSince: MemoryLwqlUnconfirmedSinceRepository.create(),
      };
      return { deps, done: runLwqlReconvergence(deps)(wakeOnce, { attempt: 2 }) };
    }

    /** @scenario "The reconvergence check fills the key-map rows a project lacks" */
    it("only fills, leaving drift, converges and the probe to the next wake's check", async () => {
      const { deps, done } = redelivered(() => Promise.resolve());
      await done;

      expect(deps.fillKeyMap).toHaveBeenCalledTimes(1);
      expect(deps.findDrift).not.toHaveBeenCalled();
      expect(deps.convergeAppOwned).not.toHaveBeenCalled();
      expect(deps.probe).not.toHaveBeenCalled();
      expect(deps.converge).not.toHaveBeenCalled();
      expect(deps.refreshAnswer).not.toHaveBeenCalled();
    });

    /** @scenario "The reconvergence check fills the key-map rows a project lacks" */
    it("fails again with the ClickHouse error as the cause when the fill fails again", async () => {
      const refused = new Error("ECONNREFUSED");
      const { deps, done } = redelivered(() => Promise.reject(refused));

      await expect(done).rejects.toMatchObject({ cause: refused });
      expect(deps.probe).not.toHaveBeenCalled();
    });
  });
});

describe("given the pipeline's check, delivered by its outbox", () => {
  /** The built pipeline over an app whose first `failures` fills fail; drift reads in turn. */
  function deliveredChecks({
    failures,
    drifts = [],
  }: {
    failures: number;
    drifts?: LwqlAppOwnedDrift[];
  }) {
    const fill = { failuresLeft: failures, runs: 0 };
    const processManager = buildLwqlReconvergence({
      unconfirmedSince: MemoryLwqlUnconfirmedSinceRepository.create(),
      app: {
        probeLwqlAccessModelOwner: () => Promise.resolve("config_store"),
        refreshLwqlAccessModelAnswer: () => Promise.resolve(),
        keepLwqlReaderProfile: () => Promise.resolve(),
        convergeLwqlAccessModel: () => Promise.resolve(),
        findLwqlAppOwnedDrift: () => Promise.resolve(drifts.shift() ?? healthy),
        convergeLwqlAppOwnedObjects: () => Promise.resolve(),
        syncLwqlKeyMapRow: () => Promise.resolve(),
        pushLwqlKeyMap: () => Promise.resolve({}),
        findPushedLwqlOrganizationIds: () => [],
        fillLwqlProjectKeys: () => {
          fill.runs += 1;
          if (fill.failuresLeft === 0) return Promise.resolve({});
          fill.failuresLeft -= 1;
          return Promise.reject(new Error("ECONNREFUSED"));
        },
      },
    }).processManagers.get(LWQL_RECONVERGENCE_PROCESS_NAME);
    const reconverge = processManager?.config.intents.reconverge;
    const outbox = processManager?.config.outbox;
    if (!reconverge || !outbox?.maxAttempts || !outbox.retryDelayMs) {
      throw new Error("the reconvergence pipeline declares no retrying reconverge intent");
    }
    const { run } = reconverge;
    const { maxAttempts, retryDelayMs } = outbox;

    /** One wake's check, delivered again after each failure as the outbox does; its deliveries. */
    async function deliver(payload: JsonValue): Promise<number> {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const delivery = {
          processName: LWQL_RECONVERGENCE_PROCESS_NAME,
          projectId: "__global__",
          processKey: LWQL_RECONVERGENCE_PROCESS_NAME,
          tenantId: "__global__",
          messageKey: "reconverge",
          attempt,
        };
        const settled = await run(payload, delivery).then(
          () => true,
          () => false,
        );
        if (settled) return attempt;
      }
      throw new Error("the check died after every delivery failed");
    }
    return { fill, deliver, maxAttempts, retryDelayMs };
  }

  describe("when an asked-for fill fails", () => {
    /** @scenario "The reconvergence check fills the key-map rows a project lacks" */
    it("delivers the check again until a fill succeeds", async () => {
      const { fill, deliver } = deliveredChecks({ failures: 2 });

      expect(await deliver({ scheduledFor: FIRST_SLOT, fillKeyMap: true })).toBe(3);
      expect(fill.runs).toBe(3);
    });

    /** @scenario "The reconvergence check fills the key-map rows a project lacks" */
    it("backs off from 5 minutes to every 2 hours, and gives up before the next day's ask", () => {
      const { maxAttempts, retryDelayMs } = deliveredChecks({ failures: 0 });
      const delays = Array.from({ length: maxAttempts - 1 }, (_, i) =>
        retryDelayMs({ attempt: i + 1 }),
      );
      const lastDeliveryAfterMs = delays.reduce((sum, delay) => sum + delay, 0);

      expect(delays.slice(0, 3)).toEqual([5, 10, 20].map((minutes) => minutes * 60_000));
      expect(Math.max(...delays)).toBe(2 * HOUR);
      expect(lastDeliveryAfterMs).toBeLessThan(LWQL_KEY_MAP_REFILL_MS);
      expect(lastDeliveryAfterMs + 2 * HOUR).toBeGreaterThan(LWQL_KEY_MAP_REFILL_MS);
    });

    /** @scenario "The reconvergence check fills the key-map rows a project lacks" */
    it("asks for no other fill after one succeeds until a day after the ask", async () => {
      const { fill, deliver } = deliveredChecks({ failures: 3 });
      const perDay = LWQL_KEY_MAP_REFILL_MS / LWQL_RECONVERGENCE_INTERVAL_MS;
      let state = LWQL_RECONVERGENCE_INITIAL_STATE;
      const runsAfter: number[] = [];
      for (let slot = 0; slot <= perDay; slot++) {
        const next = wake(state, FIRST_SLOT + slot * LWQL_RECONVERGENCE_INTERVAL_MS);
        await deliver(next.reconverge.mock.calls[0]?.[1] ?? null);
        runsAfter.push(fill.runs);
        state = next.evolution.state;
      }

      expect(runsAfter[0]).toBe(4);
      expect(runsAfter[perDay - 1]).toBe(4);
      expect(runsAfter[perDay]).toBe(5);
    });
  });

  describe("when the fill after a converge that repaired the key map fails", () => {
    /** @scenario "The reconvergence check fills the key-map rows a project lacks" */
    it("fills on the next delivery, though the key map now reads as present", async () => {
      const repaired: LwqlAppOwnedDrift = {
        clickHouse: ["api_key_tenants"],
        postgres: [],
        isKeyMapMissing: true,
      };
      const { fill, deliver } = deliveredChecks({ failures: 1, drifts: [repaired] });

      expect(await deliver({ scheduledFor: FIRST_SLOT, fillKeyMap: false })).toBe(2);
      expect(fill.runs).toBe(2);
    });
  });
});

describe("given the SQL-mode owner probe", () => {
  const run = (owner: LwqlAccessModelOwner | Error) => {
    const converge = vi.fn(() => Promise.resolve());
    const probe = () => (owner instanceof Error ? Promise.reject(owner) : Promise.resolve(owner));
    return {
      converge,
      done: runLwqlReconvergence({
        probe,
        refreshAnswer: () => Promise.resolve(),
        keepReaderProfile: () => Promise.resolve(),
        converge,
        findDrift: () => Promise.resolve(healthy),
        convergeAppOwned: () => Promise.resolve(),
        fillKeyMap: () => Promise.resolve(),
        unconfirmedSince: MemoryLwqlUnconfirmedSinceRepository.create(),
      })(wakeOnce),
    };
  };

  /** @scenario "The app re-provisions once the ClickHouse config store releases the LangWatchQL access model" */
  it("re-provisions only once neither store owns the model, and never on a probe error", async () => {
    for (const owner of ["config_store", "sql_store", new Error("ECONNREFUSED")] as const) {
      const { converge, done } = run(owner);
      await done;
      expect(converge).not.toHaveBeenCalled();
    }
    const released = run("none");
    await released.done;
    expect(released.converge).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A re-provision in flight finishes before the worker lets the app close" */
  it("resolves only once the re-provision has finished", async () => {
    const order: string[] = [];
    const converge = () =>
      new Promise<void>((resolve) => {
        setTimeout(() => {
          order.push("converged");
          resolve();
        }, 5);
      });
    await runLwqlReconvergence({
      probe: () => Promise.resolve("none"),
      refreshAnswer: () => Promise.resolve(),
      keepReaderProfile: () => Promise.resolve(),
      converge,
      findDrift: () => Promise.resolve(healthy),
      convergeAppOwned: () => Promise.resolve(),
      fillKeyMap: () => Promise.resolve(),
      unconfirmedSince: MemoryLwqlUnconfirmedSinceRepository.create(),
    })(wakeOnce);
    order.push("intent resolved");
    expect(order).toEqual(["converged", "intent resolved"]);
  });
});

describe("given the check stores the access model's answer", () => {
  const STORE_FAILED = "lwql could not store whether the access model is provisioned";

  /** The gate's own refresh over memory answers and the given probe, as the worker composes it. */
  function gateOver(probeOwner: () => Promise<LwqlAccessModelOwner>) {
    const answers = MemoryLangWatchQLAccessModelAnswerRepository.create();
    const gate = LangWatchQLPlacementGateService.create({
      placement: MemoryLangWatchQLPlacementRepository.create(),
      target: { configured: true, origin: MEMORY_SHARED_ORIGIN },
      accessModel: { configured: true, probeOwner },
      privateAccessModel: { probe: () => Promise.resolve("provisioned") },
      answers,
      conflicts: MemoryLwqlKeyMapConflictRepository.create(),
      keyMapModeOf: () => ({ kind: "mode", mode: "postgres" }),
    });
    return { answers, refreshAnswer: () => gate.refreshAccessModelAnswer() };
  }

  function checkOver({
    refreshAnswer,
    probe = () => Promise.resolve("config_store"),
    converge = () => Promise.resolve(),
    keepReaderProfile = () => Promise.resolve(),
  }: {
    refreshAnswer: () => Promise<void>;
    keepReaderProfile?: () => Promise<void>;
    probe?: () => Promise<LwqlAccessModelOwner>;
    converge?: () => Promise<void>;
  }) {
    return runLwqlReconvergence({
      probe,
      refreshAnswer,
      keepReaderProfile,
      converge,
      findDrift: () => Promise.resolve(healthy),
      convergeAppOwned: () => Promise.resolve(),
      fillKeyMap: () => Promise.resolve(),
      unconfirmedSince: MemoryLwqlUnconfirmedSinceRepository.create(),
    })(wakeOnce);
  }

  describe("when an older release wrote the reader's profile again", () => {
    /** @scenario "The reader's profile gets the setting back after another version wrote it" */
    it("looks at the profile at every check of a model written through SQL, and at no other", async () => {
      const owners: LwqlAccessModelOwner[] = ["sql_store", "sql_store", "config_store", "none"];
      const keepReaderProfile = vi.fn(() => Promise.resolve());
      for (const owner of owners) {
        await checkOver({
          refreshAnswer: () => Promise.resolve(),
          probe: () => Promise.resolve(owner),
          keepReaderProfile,
        });
      }

      expect(keepReaderProfile).toHaveBeenCalledTimes(2);
    });
  });

  describe("when the server holds a provisioned access model", () => {
    /** @scenario "Each reconvergence check stores the access model's answer for its server" */
    it("stores provisioned for the server's origin", async () => {
      const { answers, refreshAnswer } = gateOver(() => Promise.resolve("sql_store"));

      await checkOver({ refreshAnswer });

      expect(await answers.findAnswer({ origin: MEMORY_SHARED_ORIGIN })).toBe("provisioned");
    });
  });

  describe("when the check provisions the access model in SQL mode", () => {
    /** @scenario "A check that provisions the access model stores the new answer before it ends" */
    it("stores the answer after it provisioned, within the same check", async () => {
      let owner: LwqlAccessModelOwner = "none";
      const { answers, refreshAnswer } = gateOver(() => Promise.resolve(owner));

      await checkOver({
        refreshAnswer,
        probe: () => Promise.resolve(owner),
        converge: () => {
          owner = "sql_store";
          return Promise.resolve();
        },
      });

      expect(await answers.findAnswer({ origin: MEMORY_SHARED_ORIGIN })).toBe("provisioned");
    });
  });

  describe("when the probe fails", () => {
    /** @scenario "A probe that fails stores nothing and the check still completes" */
    it("stores nothing, completes and warns", async () => {
      const { answers, refreshAnswer } = gateOver(() =>
        Promise.reject(new Error("connect ECONNREFUSED 8123")),
      );

      await expect(checkOver({ refreshAnswer })).resolves.toBeUndefined();

      expect(await answers.findAnswer({ origin: MEMORY_SHARED_ORIGIN })).toBeNull();
      expect(logCalls).toContainEqual(
        expect.objectContaining({ level: "warn", message: expect.stringContaining(STORE_FAILED) }),
      );
    });
  });

  describe("when the answer store does not answer, as Redis's offline queue does while it is down", () => {
    /** @scenario "A store that does not answer does not hold the check" */
    it("gives up after the timeout, completes and warns", async () => {
      vi.useFakeTimers();
      try {
        const done = checkOver({ refreshAnswer: () => new Promise<void>(() => undefined) });
        let settled = false;
        void done.then(() => (settled = true));
        await vi.advanceTimersByTimeAsync(LWQL_UNCONFIRMED_CLOCK_TIMEOUT_MS - 1);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await expect(done).resolves.toBeUndefined();
        expect(logCalls).toContainEqual(
          expect.objectContaining({
            level: "warn",
            message: expect.stringContaining(STORE_FAILED),
          }),
        );
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("when the answer store refuses the write", () => {
    /** @scenario "A store that refuses the answer does not fail the check" */
    it("completes and warns", async () => {
      await expect(
        checkOver({ refreshAnswer: () => Promise.reject(new Error("connect ECONNREFUSED 6379")) }),
      ).resolves.toBeUndefined();

      expect(logCalls).toContainEqual(
        expect.objectContaining({ level: "warn", message: expect.stringContaining(STORE_FAILED) }),
      );
    });
  });
});
