/**
 * The placement gate every LangWatchQL run passes before any SQL runs (ADR-200).
 * Spec: specs/lwql/isolation.feature
 * Spec: modules/analytics/specs/analytics-lwql-access-model-answer.feature
 * @vitest-environment node
 */
import {
  ClickHouseUnavailableError,
  LangWatchQLUnavailableError,
} from "@langwatch/analytics-contract";
import type { TenantRoute } from "@langwatch/clickhouse-client";
import type * as Observability from "@langwatch/observability";
import { PrivateDataplaneUnavailableError } from "@langwatch/process-stores";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createLangWatchQLService,
  EVERY_CATALOGUE_PERMISSION,
  RecordingLangWatchQLExecutor,
} from "../../app/__tests__/analytics.fixture.ts";
import { LWQL_RECONVERGENCE_INTERVAL_MS } from "../../eventing/analytics-lwql-reconvergence.process.ts";
import {
  keyMapCheckingExecutor,
  keyMapIncompleteRaised,
} from "../../repositories/clickhouse/__tests__/lwql-key-map-refusal.fixture.ts";
import { RoutedLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-routed-executor.repository.ts";
import {
  LWQL_ACCESS_MODEL_ANSWER_TTL_MS,
  LWQL_REFRESHED_ANSWER_TTL_MS,
  type LangWatchQLAccessModelAnswer,
  type LangWatchQLAccessModelAnswerRepository,
} from "../../repositories/langwatch-ql-access-model-answer.repository.ts";
import type {
  LangWatchQLExecutorRepository,
  LangWatchQLTarget,
} from "../../repositories/langwatch-ql-executor.repository.ts";
import type { LwqlKeyMapConflictRepository } from "../../repositories/langwatch-ql-key-map-conflict.repository.ts";
import type { LangWatchQLPlacementRepository } from "../../repositories/langwatch-ql-placement.repository.ts";
import { MemoryLangWatchQLAccessModelAnswerRepository } from "../../repositories/memory/memory.langwatch-ql-access-model-answer.repository.ts";
import { MemoryLwqlKeyMapConflictRepository } from "../../repositories/memory/memory.langwatch-ql-key-map-conflict.repository.ts";
import {
  MEMORY_SHARED_ORIGIN,
  MemoryLangWatchQLPlacementRepository,
} from "../../repositories/memory/memory.langwatch-ql-placement.repository.ts";
import type { LwqlAccessModelOwner } from "../../rules/langwatch-ql-config-store.rules.ts";
import type { LwqlKeyMapModeResult } from "../../rules/lwql-private-key-map-mode.rules.ts";
import { privateReaderOf } from "../../rules/lwql-private-reader.rules.ts";
import { LangWatchQLPlacementGateService } from "../langwatch-ql-placement-gate.service.ts";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

/** The ClickHouse client double the shipped executor sends through: `queryMock` answers. */
vi.mock("@clickhouse/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createClient: () => ({ query: queryMock, close: async () => undefined }),
}));

const TEST_READER = ({ organizationId }: { organizationId: string }) =>
  privateReaderOf({ keyPepper: "test-pepper", organizationId });

const { warnings } = vi.hoisted(() => ({ warnings: [] as string[] }));
vi.mock("@langwatch/observability", async (importActual) => {
  const actual = await importActual<typeof Observability>();
  const quiet = () => undefined;
  return {
    ...actual,
    createLogger: () => ({
      info: quiet,
      debug: quiet,
      error: quiet,
      warn: (...args: unknown[]) => warnings.push(String(args.at(-1))),
    }),
  };
});

beforeEach(() => {
  warnings.length = 0;
});

const SHARED = { id: "project-shared", lwqlKey: "lwql-shared" };
const ROUTED = { id: "project-routed", lwqlKey: "lwql-routed" };
const UNROUTED = { id: "project-recorded-private", lwqlKey: "lwql-recorded-private" };

const POSTGRES: LwqlKeyMapModeResult = { kind: "mode", mode: "postgres" };
const PUSHED: LwqlKeyMapModeResult = { kind: "mode", mode: "pushed" };

const KEY_MAP_INCOMPLETE_MESSAGE =
  "LangWatchQL cannot answer: this organisation's key map on its own ClickHouse does not cover " +
  "every project in the query, or holds a row that conflicts with it. If this persists, contact " +
  "LangWatch support.";

const KEY_MAP_CONFLICT_MESSAGE =
  "LangWatchQL cannot answer: this organisation's key map on its own ClickHouse holds a " +
  "project of another organisation. Contact LangWatch support.";

const UNREADABLE_ROUTE: Pick<LangWatchQLPlacementRepository, "placementOf"> = {
  placementOf: () => Promise.reject(new Error("tenant has no known organisation")),
};

/** A refused connection as Node and ioredis report it: the code rides on the error. */
const connectionRefused = () =>
  Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:6379"), { code: "ECONNREFUSED" });

const REDIS_DOWN: LangWatchQLAccessModelAnswerRepository = {
  findAnswer: () => Promise.reject(connectionRefused()),
  recordAnswer: () => Promise.reject(connectionRefused()),
};

/** The gate's refusal when a read it needs failed in a way a retry can clear. */
const UNDECIDED_RIGHT_NOW_MESSAGE =
  "LangWatchQL could not check where this organisation's data is right now. Try again shortly.";

/** The router's refusal for an organisation recorded private whose route variable is unset. */
const routeVariableMissing = () =>
  new PrivateDataplaneUnavailableError({
    organizationId: "org-routed",
    kind: "clickhouse",
    variable: "CLICKHOUSE_URL__org-routed",
    problem: "missing",
  });

/** A refusal's code, or `answered`. */
function codeOf(run: Promise<unknown>): Promise<string> {
  return run.then(
    () => "answered",
    (error: unknown) =>
      error instanceof Error && "code" in error ? String(error.code) : String(error),
  );
}

/**
 * The real service over a real routed executor, behind the real gate: `ROUTED` routes to its own
 * ClickHouse, every other project to the shared one. Records each route ask and executor built.
 */
function routedServiceOver({
  privateAnswer = "provisioned",
}: { privateAnswer?: LangWatchQLAccessModelAnswer } = {}) {
  const routeAsks: (readonly string[])[] = [];
  const built: { target: LangWatchQLTarget; executor: RecordingLangWatchQLExecutor }[] = [];
  const router = RoutedLangWatchQLExecutorRepository.create({
    privateReader: TEST_READER,
    connection: {
      url: MEMORY_SHARED_ORIGIN,
      username: "langwatch_lwql",
      password: "lwql-password",
      database: "analytics",
      tenantSetting: "custom_lwql_key_hash",
    },
    route: ({ tenantIds }) => {
      routeAsks.push(tenantIds);
      const route: TenantRoute = tenantIds.includes(ROUTED.id)
        ? {
            kind: "private",
            organizationId: "org-routed",
            url: "https://route-user:route-password@routed.invalid:8443/acme_db",
          }
        : { kind: "shared" };
      return Promise.resolve(route);
    },
    createExecutor: ({ target }) => {
      const executor = new RecordingLangWatchQLExecutor();
      built.push({ target, executor });
      return executor;
    },
  });
  const service = createLangWatchQLService({
    executor: router,
    database: "analytics",
    placement: LangWatchQLPlacementGateService.create({
      placement: MemoryLangWatchQLPlacementRepository.create({ routedTenants: [ROUTED.id] }),
      target: { configured: true, origin: MEMORY_SHARED_ORIGIN },
      accessModel: { configured: true, probeOwner: () => Promise.resolve("sql_store") },
      privateAccessModel: { probe: () => Promise.resolve(privateAnswer) },
      answers: MemoryLangWatchQLAccessModelAnswerRepository.create(),
      conflicts: MemoryLwqlKeyMapConflictRepository.create(),
      keyMapModeOf: () => POSTGRES,
    }),
  });
  const protections = { catalogue: EVERY_CATALOGUE_PERMISSION };
  const everyEntry = async (project: { id: string; lwqlKey: string }) => ({
    query: await codeOf(service.execute({ project, protections, sql: "SELECT 1" })),
    pass: await codeOf(
      service.executePass({
        project,
        protections,
        sql: "SELECT 1",
        pass: { kind: "probe" },
        isInstantEvalsEnabled: false,
      }),
    ),
    validation: await codeOf(
      service.validateForRun({ projectId: project.id, protections, sql: "SELECT 1" }),
    ),
  });
  return { everyEntry, routeAsks, built };
}

/**
 * The real service over a recording executor, its gate over the given route and access model.
 * `stored` is the answer a worker stored before the first run; `owner: null` cannot probe.
 */
function serviceOver({
  owner = () => Promise.resolve("sql_store"),
  configured = true,
  targetConfigured = true,
  privateAnswer = () => Promise.resolve("provisioned"),
  origin = MEMORY_SHARED_ORIGIN,
  answers = MemoryLangWatchQLAccessModelAnswerRepository.create(),
  stored = "provisioned",
  placement = MemoryLangWatchQLPlacementRepository.create({
    routedTenants: [ROUTED.id],
    recordedPrivateTenants: [UNROUTED.id],
  }),
  conflicts = MemoryLwqlKeyMapConflictRepository.create(),
  mode = POSTGRES,
  sendTo,
}: {
  owner?: (() => Promise<LwqlAccessModelOwner>) | null;
  configured?: boolean;
  /** Whether config names a LangWatchQL server at all. */
  targetConfigured?: boolean;
  privateAnswer?: () => Promise<LangWatchQLAccessModelAnswer>;
  origin?: string;
  answers?: LangWatchQLAccessModelAnswerRepository;
  stored?: LangWatchQLAccessModelAnswer | null;
  placement?: Pick<LangWatchQLPlacementRepository, "placementOf">;
  conflicts?: Pick<LwqlKeyMapConflictRepository, "findMarkedOrganizationIds">;
  mode?: LwqlKeyMapModeResult;
  /** The executor an admitted run goes to, in place of the recording one. */
  sendTo?: LangWatchQLExecutorRepository;
} = {}) {
  const executor = new RecordingLangWatchQLExecutor();
  let probes = 0;
  let privateProbes = 0;
  const gate = LangWatchQLPlacementGateService.create({
    placement,
    target: targetConfigured ? { configured: true, origin } : { configured: false },
    accessModel: {
      configured,
      probeOwner:
        owner === null
          ? null
          : () => {
              probes += 1;
              return owner();
            },
    },
    privateAccessModel: {
      probe: () => {
        privateProbes += 1;
        return privateAnswer();
      },
    },
    answers,
    conflicts,
    keyMapModeOf: () => mode,
  });
  const service = createLangWatchQLService({
    executor: sendTo ?? executor,
    database: "analytics",
    placement: gate,
  });
  const ready =
    stored === null
      ? Promise.resolve()
      : answers.recordAnswer({ origin, answer: stored, ttlMs: LWQL_ACCESS_MODEL_ANSWER_TTL_MS });
  const run = async (project: { id: string; lwqlKey: string }) => {
    await ready;
    return codeOf(
      service.execute({
        project,
        protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
        sql: "SELECT 1",
      }),
    );
  };
  const refusal = async (project: { id: string; lwqlKey: string }) => {
    await ready;
    return service
      .execute({
        project,
        protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
        sql: "SELECT 1",
      })
      .then(
        () => null,
        (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
      );
  };
  return {
    executor,
    run,
    refusal,
    answers,
    refresh: () => gate.refreshAccessModelAnswer(),
    probes: () => probes,
    privateProbes: () => privateProbes,
  };
}

describe("LangWatchQLPlacementGateService", () => {
  describe("given an organisation whose data is on the provisioned LangWatchQL server", () => {
    /** @scenario "An organisation on the shared server is answered" */
    it("lets the query through to the executor", async () => {
      const { executor, run } = serviceOver();

      expect(await run(SHARED)).toBe("answered");
      expect(executor.calls.length).toBeGreaterThan(0);
    });
  });

  describe("given an organisation routed to its own ClickHouse whose server is provisioned", () => {
    /** @scenario "A routed organisation whose server is provisioned is answered on its own server" */
    it("lets the query through, asking the private probe and never the shared one", async () => {
      const { executor, run, probes, privateProbes } = serviceOver();

      expect(await run(ROUTED)).toBe("answered");
      expect(executor.calls.length).toBeGreaterThan(0);
      expect(privateProbes()).toBe(1);
      expect(probes()).toBe(0);
    });

    /** @scenario "A routed organisation whose server is provisioned is answered on its own server" */
    it("holds the private answer apart from the shared server's, though the origin is the same", async () => {
      const { executor, run, privateProbes } = serviceOver({
        privateAnswer: () => Promise.resolve("not_provisioned"),
        placement: {
          placementOf: ({ tenantId }) =>
            Promise.resolve({
              recordedPrivate: tenantId === ROUTED.id,
              routedPrivately: tenantId === ROUTED.id,
              organizationId: tenantId === ROUTED.id ? "org-routed" : null,
              origin: MEMORY_SHARED_ORIGIN,
            }),
        },
      });

      expect(await run(SHARED)).toBe("answered");
      const sharedCalls = executor.calls.length;
      expect(await run(ROUTED)).toBe("lwql_not_provisioned");
      expect(privateProbes()).toBe(1);
      expect(executor.calls).toHaveLength(sharedCalls);
    });
  });

  describe("given two organisations routed to one origin", () => {
    /** @scenario "A second organization on a private database claimed in the same run is refused and warned" */
    it("probes each on its own, so the first's answer never admits the second", async () => {
      const answers: LangWatchQLAccessModelAnswer[] = ["provisioned", "not_provisioned"];
      const { run, privateProbes } = serviceOver({
        privateAnswer: () => Promise.resolve(answers.shift() ?? "not_provisioned"),
        placement: {
          placementOf: ({ tenantId }) =>
            Promise.resolve({
              recordedPrivate: true,
              routedPrivately: true,
              organizationId: tenantId === ROUTED.id ? "org-first" : "org-second",
              origin: "http://one-server.invalid:8123",
            }),
        },
      });

      expect(await run(ROUTED)).toBe("answered");
      expect(await run(UNROUTED)).toBe("lwql_not_provisioned");
      expect(privateProbes()).toBe(2);
    });
  });

  describe("given an organisation routed to its own ClickHouse whose server is not provisioned", () => {
    /** @scenario "An organisation routed to a private ClickHouse that is not provisioned is refused before any SQL runs" */
    it("refuses lwql_not_provisioned and never calls the executor", async () => {
      const { executor, run } = serviceOver({
        privateAnswer: () => Promise.resolve("not_provisioned"),
      });

      expect(await run(ROUTED)).toBe("lwql_not_provisioned");
      expect(executor.calls).toEqual([]);
    });

    /** @scenario "A private server that cannot be probed refuses rather than falling back" */
    it("refuses lwql_unavailable when the private server cannot be probed", async () => {
      const { executor, run } = serviceOver({
        privateAnswer: () => Promise.reject(new Error("connect ECONNREFUSED")),
      });

      expect(await run(ROUTED)).toBe("lwql_unavailable");
      expect(executor.calls).toEqual([]);
    });

    /** @scenario "A gate read that a retry can clear is refused as passing" */
    it("marks a refused connection retryable, saying it could not check right now", async () => {
      const { refusal } = serviceOver({ privateAnswer: () => Promise.reject(connectionRefused()) });

      expect(await refusal(ROUTED)).toMatchObject({
        code: "lwql_unavailable",
        message: UNDECIDED_RIGHT_NOW_MESSAGE,
        retryable: true,
      });
    });

    /** @scenario "A gate read that fails for a lasting reason is not refused as passing" */
    it("marks a missing route variable not retryable", async () => {
      const { refusal } = serviceOver({
        privateAnswer: () => Promise.reject(routeVariableMissing()),
      });

      expect(await refusal(ROUTED)).toMatchObject({ code: "lwql_unavailable", retryable: false });
    });

    /** @scenario "A gate read that fails for a lasting reason is not refused as passing" */
    it("keeps a lasting unavailable refusal from below lasting, in its own words", async () => {
      const message = "LangWatchQL is not available for this organization's ClickHouse.";
      const { refusal } = serviceOver({
        privateAnswer: () => Promise.reject(new LangWatchQLUnavailableError({ message })),
      });

      expect(await refusal(ROUTED)).toMatchObject({ message, retryable: false });
    });

    /** @scenario "A gate read that a retry can clear is refused as passing" */
    it("keeps an unreachable pushed server's refusal passing, in its own words", async () => {
      const message =
        "LangWatchQL cannot reach this organization's ClickHouse right now. Try again shortly.";
      const unreachable = new LangWatchQLUnavailableError({
        message,
        retryable: true,
        reasons: [new ClickHouseUnavailableError()],
      });
      const { refusal } = serviceOver({ privateAnswer: () => Promise.reject(unreachable) });

      expect(await refusal(ROUTED)).toMatchObject({ message, retryable: true });
    });
  });

  describe("given a routed organisation behind a routed executor", () => {
    /** @scenario "A routed organisation is refused before its routed executor is built" */
    it("refuses lwql_not_provisioned at every entry and builds no executor for its ClickHouse", async () => {
      const { everyEntry, routeAsks, built } = routedServiceOver({
        privateAnswer: "not_provisioned",
      });

      expect(await everyEntry(ROUTED)).toEqual({
        query: "lwql_not_provisioned",
        pass: "lwql_not_provisioned",
        validation: "lwql_not_provisioned",
      });
      expect(routeAsks).toEqual([]);
      expect(built.map(({ target }) => target)).toEqual(["shared"]);
      expect(built.flatMap(({ executor }) => executor.calls)).toEqual([]);
    });

    /** @scenario "A routed organisation whose server is provisioned is answered on its own server" */
    it("runs a provisioned organisation on an executor built for its own ClickHouse", async () => {
      const { everyEntry, routeAsks, built } = routedServiceOver();

      expect(await everyEntry(ROUTED)).toEqual({
        query: "answered",
        pass: "answered",
        validation: "answered",
      });
      expect(routeAsks).toEqual([[ROUTED.id], [ROUTED.id], [ROUTED.id]]);
      expect(built.map(({ target }) => target)).toEqual(["shared", "private"]);
      expect(built[0]?.executor.calls).toEqual([]);
      expect(built[1]?.executor.calls.length).toBeGreaterThan(0);
    });

    /** @scenario "A routed organisation is refused before its routed executor is built" */
    it("asks the route for an admitted shared organisation, so the silence above is the gate's", async () => {
      const { everyEntry, routeAsks, built } = routedServiceOver();

      expect(await everyEntry(SHARED)).toEqual({
        query: "answered",
        pass: "answered",
        validation: "answered",
      });
      expect(routeAsks).toEqual([[SHARED.id], [SHARED.id], [SHARED.id]]);
      expect(built.map(({ target }) => target)).toEqual(["shared"]);
    });
  });

  describe("given an organisation recorded private whose route variable is missing", () => {
    /** @scenario "An organisation recorded private whose route is missing is refused, never shared" */
    it("refuses lwql_unavailable, though its route resolves to the LangWatchQL server", async () => {
      const { executor, run } = serviceOver();

      expect(await run(UNROUTED)).toBe("lwql_unavailable");
      expect(executor.calls).toEqual([]);
    });

    it("is not retryable, since only setting the route variable clears it", async () => {
      const { refusal } = serviceOver();

      expect(await refusal(UNROUTED)).toMatchObject({ code: "lwql_unavailable", retryable: false });
    });
  });

  describe("given LangWatchQL pointed at a server other than the shared one", () => {
    it("refuses a shared organisation lwql_not_provisioned, comparing the servers themselves", async () => {
      const { executor, run } = serviceOver({ origin: "http://elsewhere.invalid:8123" });

      expect(await run(SHARED)).toBe("lwql_not_provisioned");
      expect(executor.calls).toEqual([]);
    });
  });

  describe("given the organisation's route cannot be read", () => {
    /** @scenario "A gate that cannot decide refuses rather than falling back" */
    it("refuses lwql_unavailable and never calls the executor", async () => {
      const { executor, run } = serviceOver({ placement: UNREADABLE_ROUTE });

      expect(await run(SHARED)).toBe("lwql_unavailable");
      expect(executor.calls).toEqual([]);
    });

    /** @scenario "A gate read that fails for a lasting reason is not refused as passing" */
    it("marks an unrecognised read failure not retryable", async () => {
      const { refusal } = serviceOver({ placement: UNREADABLE_ROUTE });

      expect(await refusal(SHARED)).toMatchObject({ code: "lwql_unavailable", retryable: false });
    });

    /** @scenario "A gate read that a retry can clear is refused as passing" */
    it("marks a store it cannot reach retryable, saying it could not check right now", async () => {
      const { refusal } = serviceOver({ answers: REDIS_DOWN, stored: null });

      expect(await refusal(SHARED)).toMatchObject({
        code: "lwql_unavailable",
        message: UNDECIDED_RIGHT_NOW_MESSAGE,
        retryable: true,
      });
    });

    it("refuses lwql_unavailable when the access model cannot be probed", async () => {
      const { executor, run } = serviceOver({
        owner: () => Promise.reject(new Error("connect ECONNREFUSED")),
        stored: null,
      });

      expect(await run(SHARED)).toBe("lwql_unavailable");
      expect(executor.calls).toEqual([]);
    });

    it("refuses lwql_unavailable when the store holding the answer fails", async () => {
      const { executor, run, probes } = serviceOver({ answers: REDIS_DOWN, stored: null });

      expect(await run(SHARED)).toBe("lwql_unavailable");
      expect(executor.calls).toEqual([]);
      expect(probes()).toBe(0);
    });
  });

  describe("given config names no server to hold the access model", () => {
    it("refuses lwql_not_provisioned without probing or reading the stored answer", async () => {
      const { executor, run, probes } = serviceOver({
        configured: false,
        answers: REDIS_DOWN,
        stored: null,
      });

      expect(await run(SHARED)).toBe("lwql_not_provisioned");
      expect(executor.calls).toEqual([]);
      expect(probes()).toBe(0);
    });

    /** @scenario "A process that names no LangWatchQL server, or holds no identity to probe with, stores nothing" */
    it("stores no answer when the worker refreshes", async () => {
      const { answers, refresh, probes } = serviceOver({ configured: false, stored: null });

      await refresh();

      expect(await answers.findAnswer({ origin: MEMORY_SHARED_ORIGIN })).toBeNull();
      expect(probes()).toBe(0);
    });
  });

  describe("given config names no LangWatchQL server at all", () => {
    it("refuses lwql_unavailable, not retryable, so it reads as not set up", async () => {
      const { executor, refusal } = serviceOver({ targetConfigured: false });

      expect(await refusal(SHARED)).toMatchObject({ code: "lwql_unavailable", retryable: false });
      expect(executor.calls).toEqual([]);
    });
  });

  describe("given a process holding the LangWatchQL server without the system credential", () => {
    /** @scenario "A process that names no LangWatchQL server, or holds no identity to probe with, stores nothing" */
    it("probes nothing and stores nothing when asked to refresh", async () => {
      const { answers, refresh } = serviceOver({ owner: null, stored: null });

      await refresh();

      expect(await answers.findAnswer({ origin: MEMORY_SHARED_ORIGIN })).toBeNull();
    });
  });

  describe("given no worker has stored an answer for the LangWatchQL server", () => {
    /** @scenario "A run before any worker has answered is refused as not provisioned yet, where the process cannot probe" */
    it("refuses lwql_not_provisioned as not provisioned yet in a process with no system credential", async () => {
      const { executor, run, probes } = serviceOver({ owner: null, stored: null });

      expect(await run(SHARED)).toBe("lwql_not_provisioned");
      expect(executor.calls).toEqual([]);
      expect(probes()).toBe(0);
      expect(warnings).toContainEqual(expect.stringContaining("not provisioned yet"));
    });

    /** @scenario "The placement gate probes only in a process holding the system credential" */
    it("probes once in a process holding the system credential and stores the answer", async () => {
      const { run, answers, probes } = serviceOver({
        owner: () => Promise.resolve("sql_store"),
        stored: null,
      });

      expect(await run(SHARED)).toBe("answered");
      expect(await run(SHARED)).toBe("answered");

      expect(probes()).toBe(1);
      expect(await answers.findAnswer({ origin: MEMORY_SHARED_ORIGIN })).toBe("provisioned");
    });
  });

  describe("given a worker refreshing the answer", () => {
    /** @scenario "Each reconvergence check stores the access model's answer for its server" */
    it("stores the probe's answer for the server's origin and the next run reads it", async () => {
      const { run, refresh, answers, probes } = serviceOver({ stored: null });

      await refresh();

      expect(await answers.findAnswer({ origin: MEMORY_SHARED_ORIGIN })).toBe("provisioned");
      expect(await run(SHARED)).toBe("answered");
      expect(probes()).toBe(1);
    });

    /** @scenario "A probe that fails stores nothing and the check still completes" */
    it("throws to the check and stores nothing when the probe fails", async () => {
      const { run, refresh, answers } = serviceOver({
        owner: () => Promise.reject(new Error("connect ECONNREFUSED")),
        stored: null,
      });

      await expect(refresh()).rejects.toThrow("connect ECONNREFUSED");

      expect(await answers.findAnswer({ origin: MEMORY_SHARED_ORIGIN })).toBeNull();
      // The gate's own probe fails the same way, so the run is undecided rather than answered.
      expect(await run(SHARED)).toBe("lwql_unavailable");
    });

    /** @scenario "A stored answer outlives the gap between two checks" */
    it("still answers one check interval later, and probes afresh once the answer lapsed", async () => {
      let now = 1_000_000;
      const { run, refresh, probes } = serviceOver({
        stored: null,
        answers: MemoryLangWatchQLAccessModelAnswerRepository.create({ now: () => now }),
      });

      await refresh();
      now += LWQL_RECONVERGENCE_INTERVAL_MS + 60_000;
      expect(await run(SHARED)).toBe("answered");

      expect(probes()).toBe(1);

      now += LWQL_REFRESHED_ANSWER_TTL_MS;
      expect(await run(SHARED)).toBe("answered");
      expect(probes()).toBe(2);
    });
  });

  describe("given a routed organisation whose private server the gate found not provisioned", () => {
    /** @scenario "An answer the gate stores from its own probe stands for five minutes, as on main" */
    it("probes afresh five minutes later and answers once the server is provisioned", async () => {
      let now = 1_000_000;
      let privateAnswer: LangWatchQLAccessModelAnswer = "not_provisioned";
      const { run, privateProbes } = serviceOver({
        privateAnswer: () => Promise.resolve(privateAnswer),
        answers: MemoryLangWatchQLAccessModelAnswerRepository.create({ now: () => now }),
      });

      expect(await run(ROUTED)).toBe("lwql_not_provisioned");
      privateAnswer = "provisioned";
      now += 5 * 60_000;

      expect(await run(ROUTED)).toBe("answered");
      expect(privateProbes()).toBe(2);
    });
  });

  describe("given a self-hosted install whose ClickHouse has no access model", () => {
    /** @scenario "A self-hosted install answers only once LangWatchQL is enabled and provisioned" */
    it("refuses lwql_not_provisioned, then answers once provisioned and a worker stored it", async () => {
      let owner: LwqlAccessModelOwner = "none";
      const { executor, run, refresh, probes } = serviceOver({
        owner: () => Promise.resolve(owner),
        stored: null,
      });

      await refresh();
      expect(await run(SHARED)).toBe("lwql_not_provisioned");
      owner = "config_store";
      expect(await run(SHARED)).toBe("lwql_not_provisioned");
      expect(executor.calls).toEqual([]);

      await refresh();
      expect(await run(SHARED)).toBe("answered");
      expect(await run(SHARED)).toBe("answered");
      expect(probes()).toBe(2);
    });
  });

  describe("given a pushed organisation", () => {
    const conflictedWith = async (organizationIds: readonly string[]) => {
      const conflicts = MemoryLwqlKeyMapConflictRepository.create();
      for (const organizationId of organizationIds) await conflicts.mark({ organizationId });
      return conflicts;
    };

    /** @scenario "A row naming another organisation's project refuses only the organisation being pushed" */
    it("when its conflict marker is set, then the run is refused with message B before any SQL", async () => {
      const { executor, refusal, privateProbes } = serviceOver({
        conflicts: await conflictedWith([ROUTED.id]),
        mode: PUSHED,
      });

      const error = await refusal(ROUTED);

      expect(error).toMatchObject({
        code: "lwql_unavailable",
        message: KEY_MAP_CONFLICT_MESSAGE,
        retryable: false,
      });
      expect(executor.calls).toEqual([]);
      expect(privateProbes()).toBe(0);
    });

    /** @scenario "A conflict the push has not marked yet reads as passing until it is marked" */
    it("when a conflict is unmarked, then it reads as passing until a push marks it", async () => {
      queryMock.mockReset();
      queryMock.mockRejectedValue(keyMapIncompleteRaised());
      const conflicts = MemoryLwqlKeyMapConflictRepository.create();
      const { refusal } = serviceOver({
        conflicts,
        mode: PUSHED,
        sendTo: keyMapCheckingExecutor(),
      });

      expect(await refusal(ROUTED)).toMatchObject({
        code: "lwql_unavailable",
        message: KEY_MAP_INCOMPLETE_MESSAGE,
        retryable: true,
      });
      await conflicts.mark({ organizationId: ROUTED.id });
      expect(await refusal(ROUTED)).toMatchObject({
        message: KEY_MAP_CONFLICT_MESSAGE,
        retryable: false,
      });
      expect(queryMock).toHaveBeenCalledTimes(1);
    });

    it("when only another organisation is marked, then the run answers", async () => {
      const { run } = serviceOver({
        conflicts: await conflictedWith(["org-elsewhere"]),
        mode: PUSHED,
      });

      expect(await run(ROUTED)).toBe("answered");
    });

    /** @scenario "A conflict marker that cannot be read refuses the run before any SQL" */
    it("when the marker cannot be read, then the run is refused lwql_unavailable and the executor is never called", async () => {
      const { executor, run, privateProbes } = serviceOver({
        conflicts: {
          findMarkedOrganizationIds: () => Promise.reject(new Error("connect ECONNREFUSED 6379")),
        },
        mode: PUSHED,
      });

      expect(await run(ROUTED)).toBe("lwql_unavailable");
      expect(executor.calls).toEqual([]);
      expect(privateProbes()).toBe(0);
    });
  });

  describe("given a postgres-mode organisation with a marker that cannot be read", () => {
    it("when it runs, then the marker is not consulted and the run answers", async () => {
      const { run } = serviceOver({
        conflicts: { findMarkedOrganizationIds: () => Promise.reject(new Error("redis down")) },
        mode: POSTGRES,
      });

      expect(await run(ROUTED)).toBe("answered");
    });
  });
});
