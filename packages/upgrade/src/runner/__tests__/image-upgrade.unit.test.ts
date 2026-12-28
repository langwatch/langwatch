/**
 * The image's upgrade composition: its ClickHouse reader, goose options, lines and upcasts.
 * @see specs/upgrade/upgrade-command.feature
 * @see specs/upgrade/stepping.feature
 */
import { type ClickHouseClient, ClickHouseError } from "@clickhouse/client";
import { BUSY_WAIT_MS } from "@langwatch/clickhouse-migrations";
import type * as ClickHouseMigrations from "@langwatch/clickhouse-migrations";
import { describe, expect, it, vi } from "vitest";

import {
  administeredTargetsOf,
  clickHouseRunOptions,
  clickhouseTargets,
  imageReconcilers,
  isHeldEarly,
  closingLines,
  PRIVATE_TARGET_WAIT_SECONDS,
  noClickHouseLine,
  oneReleaseApplier,
  readClickHouseTargets,
  sqlReader,
  upcastStepsOf,
} from "../image-upgrade.ts";
import { upgradeOutcome } from "../upgrade-outcome.ts";

const reconcileTTL = vi.hoisted(() => vi.fn());
const provisionManagedAppUser = vi.hoisted(() => vi.fn());
const runMigrations = vi.hoisted(() =>
  vi.fn(async (_options: { connectionUrl: string; waitSeconds?: number }) => undefined),
);
vi.mock("@langwatch/clickhouse-migrations", async (importOriginal) => ({
  ...(await importOriginal<typeof ClickHouseMigrations>()),
  reconcileTTL,
  provisionManagedAppUser,
  runMigrations,
}));

/** A ClickHouse client whose every query fails with the server error given. */
function failingClient({ code, type }: { code: string; type: string }) {
  const query: ClickHouseClient["query"] = () =>
    Promise.reject(new ClickHouseError({ message: `${type} from the server`, code, type }));
  return { query };
}

describe("the upgrade's ClickHouse reader", () => {
  /** @scenario "A ClickHouse database goose has not created yet reads as holding no goose history" */
  it("reads a database that does not exist yet as empty and fails on any other server error", async () => {
    const missing = sqlReader({ client: failingClient({ code: "81", type: "UNKNOWN_DATABASE" }) });
    await expect(missing.queryRows("SELECT 1")).resolves.toEqual([]);

    const denied = sqlReader({ client: failingClient({ code: "497", type: "ACCESS_DENIED" }) });
    await expect(denied.queryRows("SELECT 1")).rejects.toMatchObject({ code: "497" });
  });

  describe("given a server with every query slot taken", () => {
    const refusal = () =>
      new ClickHouseError({
        message: "Too many simultaneous queries. Maximum: 16.",
        code: "202",
        type: "TOO_MANY_SIMULTANEOUS_QUERIES",
      });

    /** A server that is busy for its first reads, on a clock only the waits move. */
    function busyServer({ refusals, busyWaitMs }: { refusals: number; busyWaitMs?: number }) {
      const waits: number[] = [];
      const query = vi.fn().mockResolvedValue({ json: async () => [{ version_id: 7 }] });
      for (let i = 0; i < refusals; i += 1) query.mockRejectedValueOnce(refusal());
      const reader = sqlReader({
        client: { query },
        busyWaitMs,
        wait: async (ms) => waits.push(ms),
        now: () => waits.reduce((sum, ms) => sum + ms, 0),
      });
      return { reader, waits };
    }

    /** @scenario "The upgrade's ClickHouse reads wait out a server with every query slot taken" */
    it("asks again after a growing pause until the server answers", async () => {
      const { reader, waits } = busyServer({ refusals: 3 });

      await expect(reader.queryRows("SELECT 1")).resolves.toEqual([{ version_id: 7 }]);
      expect(waits).toEqual([500, 1_000, 2_000]);
    });

    /** @scenario "The upgrade's ClickHouse reads wait out a server with every query slot taken" */
    it.each([
      { target: "shared", busyWaitMs: undefined, waitedMs: BUSY_WAIT_MS },
      { target: "private", busyWaitMs: PRIVATE_TARGET_WAIT_SECONDS * 1000, waitedMs: 5_000 },
    ])(
      "fails a $target read with code 202 after $waitedMs ms",
      async ({ busyWaitMs, waitedMs }) => {
        const { reader, waits } = busyServer({ refusals: 50, busyWaitMs });

        await expect(reader.queryRows("SELECT 1")).rejects.toMatchObject({ code: "202" });
        expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(waitedMs);
      },
    );

    it("stops waiting once the upgrade is aborted", async () => {
      const query = vi.fn().mockRejectedValue(refusal());
      const reader = sqlReader({ client: { query } });
      const read = reader.queryRows("SELECT 1", { signal: AbortSignal.abort() });

      await expect(read).rejects.toMatchObject({ name: "AbortError" });
      expect(query).toHaveBeenCalledTimes(1);
    });
  });

  /** @scenario "A private ClickHouse route with no database in its URL reads as unreadable" */
  it("reads a private route whose URL names no database as unreadable instead of throwing", async () => {
    const environment = {
      CLICKHOUSE_URL__eu__org_1: "http://eu:s3cret@clickhouse-eu.invalid:8123",
      CLICKHOUSE_URL__us__org_3: "http://us:t0psecret@clickhouse-us.invalid:8123/?database=x",
    };
    const states = await readClickHouseTargets({ inputs: { environment } });
    const unreadable = ({ target }: { target: string }) => ({
      target,
      applied: null,
      error: expect.stringContaining("Database name must be specified"),
    });
    expect(states).toEqual([
      unreadable({ target: "private:org_1" }),
      unreadable({ target: "private:org_3" }),
    ]);
    expect(JSON.stringify(states)).not.toContain("s3cret");
    expect(JSON.stringify(states)).not.toContain("t0psecret");
  });
});

describe("the upgrade task's closing lines", () => {
  const done = upgradeOutcome({ code: "done", message: "upgraded to 3.21.0", runId: "run_1" });

  describe("when BASE_HOST is set", () => {
    /** @scenario "The upgrade task's last line names the UI and what upgrade status shows" */
    it("names the UI's address and the status command on the last line", () => {
      const lines = closingLines({ outcome: done, baseHost: "https://langwatch.example.test" });
      expect(lines.at(-1)?.message).toContain("https://langwatch.example.test");
      expect(lines.at(-1)?.message).toContain("pnpm task upgrade status");
    });
  });

  describe("when BASE_HOST is not set", () => {
    /** @scenario "The upgrade task with no BASE_HOST says which variable sets the UI's address" */
    it("names BASE_HOST and the status command on the last line", () => {
      const lines = closingLines({ outcome: done, baseHost: undefined });
      expect(lines.at(-1)?.message).toContain("BASE_HOST");
      expect(lines.at(-1)?.message).toContain("pnpm task upgrade status");
    });
  });

  describe("when the run failed with a credential in its detail", () => {
    it("logs the failure as an error with its next action and without the password", () => {
      const failed = upgradeOutcome({
        code: "schema_failed",
        message: "schema failed on postgres (postgresql://lw:hunter2@db/lw)",
        detail: { targets: [{ target: "postgres", error: "postgresql://lw:hunter2@db/lw" }] },
      });
      const [first] = closingLines({ outcome: failed, baseHost: undefined });
      expect(first).toMatchObject({ level: "error", fields: { code: "schema_failed" } });
      expect(first?.fields.next).toContain("pnpm task upgrade");
      expect(JSON.stringify(first)).not.toContain("hunter2");
    });
  });
});

describe("the upgrade task with no ClickHouse target", () => {
  /** @scenario "The upgrade task with no ClickHouse target names CLICKHOUSE_URL before it starts" */
  it("warns that the api and worker refuse to serve until CLICKHOUSE_URL is set", () => {
    const line = noClickHouseLine();
    expect(line.level).toBe("warn");
    expect(line.message).toContain("CLICKHOUSE_URL");
    expect(line.fields.next).toContain("CLICKHOUSE_URL");
  });
});

describe("the upgrade's declared upcast steps", () => {
  describe("when the tasks process holds an event log", () => {
    /** @scenario "The upgrade reads each declared upcast from the booted tasks process" */
    it("answers each upcast's step id and stored events, with the rest as its report", async () => {
      const upcasts = upcastStepsOf({
        app: {
          upcastReader: () => ({
            findActiveUpcasts: async () => [
              {
                id: "upcast:entitlement:lw.usage.month_counted",
                pipeline: "entitlement",
                from: "lw.usage.month_counted",
                fromAggregateType: null,
                to: "lw.usage.month_metered",
                drainsFrom: null,
                storedEvents: 3,
              },
            ],
          }),
        },
      });

      expect(await upcasts()).toEqual([
        {
          id: "upcast:entitlement:lw.usage.month_counted",
          storedEvents: 3,
          report: {
            pipeline: "entitlement",
            from: "lw.usage.month_counted",
            fromAggregateType: null,
            to: "lw.usage.month_metered",
            drainsFrom: null,
          },
        },
      ]);
    });
  });

  describe("when the tasks process holds no event log", () => {
    /** @scenario "A tasks process without an event log hands the upgrade no upcast steps" */
    it("answers none", async () => {
      const upcasts = upcastStepsOf({ app: { upcastReader: () => undefined } });

      expect(await upcasts()).toEqual([]);
    });
  });
});

describe("clickHouseRunOptions()", () => {
  const settings = { clusterName: undefined, childEnvironment: {}, waitSeconds: 5 };

  /** @scenario "A stepped release migrates ClickHouse up to its own last goose version" */
  it("carries the release's goose version when stepping and none in one pass", () => {
    const url = "http://clickhouse:8123/langwatch";
    expect(clickHouseRunOptions({ url, settings, upTo: 2, signal: undefined }).upTo).toBe(2);
    expect(clickHouseRunOptions({ url, settings, upTo: undefined, signal: undefined })).toEqual({
      connectionUrl: url,
      clusterName: undefined,
      childEnvironment: {},
      waitSeconds: 5,
      verbose: true,
    });
    expect(
      "upTo" in clickHouseRunOptions({ url, settings, upTo: undefined, signal: undefined }),
    ).toBe(false);
  });

  /** @scenario "Each server is migrated with its own cluster and database engine" */
  it("tells goose that a target is managed", () => {
    const options = clickHouseRunOptions({
      url: "https://managed:8443/langwatch",
      settings: { ...settings, clusterName: "default", managed: true },
      upTo: undefined,
      signal: undefined,
      privateTarget: true,
    });

    expect(options).toMatchObject({ clusterName: "default", managed: true });
  });

  /** @scenario "Each server is migrated with its own cluster and database engine" */
  it("keeps the shared server's cluster and cold storage off the managed target alone", () => {
    const { targets } = clickhouseTargets({
      environment: {
        CLICKHOUSE_URL: "http://shared:8123/langwatch",
        CLICKHOUSE_CLUSTER: "shared_cluster",
        CLICKHOUSE_COLD_STORAGE_ENABLED: "true",
        CLICKHOUSE_URL__acme__org_1: "https://managed:8443/langwatch",
        CLICKHOUSE_URL__beta__org_2: "http://own:8123/langwatch",
        CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
      },
    });

    expect(
      targets.map(({ name, settings: own }) => [
        name.replace(/^private:/, ""),
        own?.clusterName,
        own?.managed,
        own?.coldStorageEnabled,
      ]),
    ).toEqual([
      ["shared", "shared_cluster", undefined, true],
      ["org_1", "default", true, false],
      ["org_2", "shared_cluster", undefined, true],
    ]);
  });

  /** @scenario "Tasks sign in to a managed server as its administrator" */
  it("migrates a managed server as the administrator set for it", () => {
    const admin = "https://admin:pw@managed:443/langwatch";
    const { targets, config } = clickhouseTargets({
      environment: {
        CLICKHOUSE_URL: "http://shared:8123/langwatch",
        CLICKHOUSE_URL__acme__org_1: "https://app:pw@managed:443/langwatch",
        CLICKHOUSE_ADMIN_URL__acme__org_1: admin,
        CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
      },
    });

    expect(targets.map(({ url }) => url)).toEqual(["http://shared:8123/langwatch", admin]);
    expect(config.privateEndpoints).toMatchObject([
      { url: admin, appUrl: "https://app:pw@managed:443/langwatch" },
    ]);
  });

  /** @scenario "A server only the upgrade can reach has the full wait" */
  it("holds a private server early only where a worker can catch it up", async () => {
    const environment = {
      CLICKHOUSE_URL: "http://shared:8123/langwatch",
      CLICKHOUSE_URL__acme__org_1: "https://app:pw@managed:443/langwatch",
      CLICKHOUSE_ADMIN_URL__acme__org_1: "https://admin:pw@managed:443/langwatch",
      CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
      CLICKHOUSE_URL__beta__org_2: "http://own:8123/langwatch",
    };
    const { targets } = clickhouseTargets({ environment });
    const readTimeouts: Record<string, number | undefined> = {};

    await readClickHouseTargets({
      inputs: { environment },
      connect: ({ url, requestTimeoutMs }) => {
        readTimeouts[new URL(url).hostname] = requestTimeoutMs;
        return { clickhouse: { queryRows: async () => [] }, close: async () => undefined };
      },
    });

    expect(targets.map((target) => [target.name, isHeldEarly(target)])).toEqual([
      ["shared", false],
      ["private:org_1", false],
      ["private:org_2", true],
    ]);
    expect(readTimeouts).toEqual({ shared: undefined, managed: undefined, own: 5_000 });
  });

  /** @scenario "A server only the upgrade can reach has the full wait" */
  it("migrates the server only this run can reach with the wait of the shared one", async () => {
    const environment = {
      CLICKHOUSE_URL__acme__org_1: "https://app:pw@127.0.0.1:1/langwatch",
      CLICKHOUSE_ADMIN_URL__acme__org_1: "https://admin:pw@127.0.0.1:1/langwatch",
      CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
      CLICKHOUSE_URL__beta__org_2: "http://default:pw@127.0.0.1:1/own",
      CLICKHOUSE_MIGRATE_WAIT_SECONDS: "180",
    };
    const applier = oneReleaseApplier({
      inputs: {
        environment,
        databaseUrl: undefined,
        postgres: { query: vi.fn() },
        steps: [],
        development: false,
      },
    });

    await applier.catchUpClickHouse?.({
      targets: new Set(["private:org_1", "private:org_2"]),
      signal: new AbortController().signal,
    });

    expect(runMigrations.mock.calls.map(([{ waitSeconds }]) => waitSeconds)).toEqual([
      180,
      PRIVATE_TARGET_WAIT_SECONDS,
    ]);
  });

  /** @scenario "Tasks sign in to a managed server as its administrator" */
  it("makes the app's user on the managed server it administers and on no other", () => {
    const routes = {
      CLICKHOUSE_URL: "http://shared:8123/langwatch",
      CLICKHOUSE_URL__acme__org_1: "https://app:pw@managed:443/langwatch",
      CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
      CLICKHOUSE_URL__beta__org_2: "http://own:8123/langwatch",
    };
    const administered = {
      ...routes,
      CLICKHOUSE_ADMIN_URL__acme__org_1: "https://admin:pw@managed:443/langwatch",
    };
    const targetsOf = (inputs: Parameters<typeof imageReconcilers>[0]["inputs"]) =>
      imageReconcilers({ inputs }).map(({ name }) => name);

    const ttls = ["clickhouse-ttl:shared", "clickhouse-ttl:private:org_1"];
    const other = "clickhouse-ttl:private:org_2";
    expect(targetsOf({ environment: administered })).toEqual([
      ...ttls,
      other,
      "clickhouse-app-user:private:org_1",
    ]);
    expect(targetsOf({ environment: routes })).toEqual([...ttls, other]);
    expect(targetsOf({ environment: { ...administered, BUILD_TIME: "1" } })).toEqual([]);
    expect(targetsOf({ environment: routes, readOnlyTargets: new Set(["private:org_1"]) })).toEqual(
      ["clickhouse-ttl:shared", other],
    );
    expect(administeredTargetsOf({ environment: administered })).toEqual(
      new Set(["private:org_1"]),
    );
    expect(administeredTargetsOf({ environment: routes })).toEqual(new Set());
  });

  /** @scenario "Organizations that share one user of a managed server get it made once" */
  it("makes the app's user once where two organizations have one URL", async () => {
    const route = "https://app:pw@managed:443/langwatch";
    const admin = "https://admin:pw@managed:443/langwatch";
    const reconcilers = imageReconcilers({
      inputs: {
        environment: {
          CLICKHOUSE_URL__acme__org_1: route,
          CLICKHOUSE_ADMIN_URL__acme__org_1: admin,
          CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
          CLICKHOUSE_URL__beta__org_2: route,
          CLICKHOUSE_ADMIN_URL__beta__org_2: admin,
          CLICKHOUSE_SERVER_KIND__beta__org_2: "managed",
          CLICKHOUSE_URL__gamma__org_3: route.replace("app", "app_three"),
          CLICKHOUSE_ADMIN_URL__gamma__org_3: admin,
          CLICKHOUSE_SERVER_KIND__gamma__org_3: "managed",
        },
      },
    });
    const steps = reconcilers.filter(({ name }) => name.startsWith("clickhouse-app-user:"));
    const { signal } = new AbortController();
    const busy = { busyWaitMs: PRIVATE_TARGET_WAIT_SECONDS * 1000, signal };
    for (const step of steps) await step.run({ signal });

    expect(reconcilers.map(({ name }) => name)).toEqual([
      "clickhouse-ttl:private:org_1",
      "clickhouse-app-user:private:org_1",
      "clickhouse-app-user:private:org_3",
    ]);
    expect(steps.map(({ target }) => target)).toEqual(["private:org_1", "private:org_3"]);
    expect(provisionManagedAppUser.mock.calls).toEqual([
      [{ adminUrl: admin, appUrl: route, busy }],
      [{ adminUrl: admin, appUrl: route.replace("app", "app_three"), busy }],
    ]);
  });

  /** @scenario "A managed server rewrites parts for expired rows once a day at most" */
  /** @scenario "A self-run server keeps its own interval for expired rows" */
  it("reconciles the TTLs of a managed server as managed and of no other", async () => {
    const reconcilers = imageReconcilers({
      inputs: {
        environment: {
          CLICKHOUSE_URL: "http://shared:8123/langwatch",
          CLICKHOUSE_URL__acme__org_1: "https://managed:8443/langwatch",
          CLICKHOUSE_URL__beta__org_2: "http://own:8123/langwatch",
          CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
        },
      },
    });
    for (const reconciler of reconcilers) {
      await reconciler.run({ signal: new AbortController().signal });
    }

    expect(
      reconcileTTL.mock.calls.map(([{ connectionUrl, managed }]) => [connectionUrl, managed]),
    ).toEqual([
      ["http://shared:8123/langwatch", false],
      ["https://managed:8443/langwatch", true],
      ["http://own:8123/langwatch", false],
    ]);
  });

  /** @scenario "The upgrade's ClickHouse statements wait out a server with every query slot taken" */
  it("waits a minute for a busy shared server and five seconds for a private one", async () => {
    reconcileTTL.mockClear();
    const reconcilers = imageReconcilers({
      inputs: {
        environment: {
          CLICKHOUSE_URL: "http://shared:8123/langwatch",
          CLICKHOUSE_URL__beta__org_2: "http://own:8123/langwatch",
        },
      },
    });
    const { signal } = new AbortController();
    for (const reconciler of reconcilers) await reconciler.run({ signal });

    expect(reconcileTTL.mock.calls.map(([{ busy }]) => busy)).toEqual([
      { busyWaitMs: 60_000, signal },
      { busyWaitMs: 5_000, signal },
    ]);
  });

  /** @scenario "A private ClickHouse target is waited for briefly before it is held" */
  it("waits the full connect wait only for the shared target", () => {
    const url = "http://clickhouse:8123/langwatch";
    const configured = { ...settings, waitSeconds: 180 };
    const waitFor = (options: { waitSeconds: number; privateTarget: boolean }) =>
      clickHouseRunOptions({
        url,
        settings: { ...settings, waitSeconds: options.waitSeconds },
        upTo: undefined,
        signal: undefined,
        privateTarget: options.privateTarget,
      }).waitSeconds;

    expect(
      clickHouseRunOptions({ url, settings: configured, upTo: undefined, signal: undefined })
        .waitSeconds,
    ).toBe(180);
    expect(waitFor({ waitSeconds: 180, privateTarget: true })).toBe(PRIVATE_TARGET_WAIT_SECONDS);
    expect(PRIVATE_TARGET_WAIT_SECONDS).toBe(5);
    expect(waitFor({ waitSeconds: 0, privateTarget: true })).toBe(0);
    expect(waitFor({ waitSeconds: 0, privateTarget: false })).toBe(0);
  });
});
