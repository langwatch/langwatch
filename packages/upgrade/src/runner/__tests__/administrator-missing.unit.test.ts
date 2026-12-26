/**
 * @vitest-environment node
 * A local HTTP server stands in for a managed ClickHouse that lets the app's user create no table.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import type * as ChildProcess from "node:child_process";
import { createServer, type Server } from "node:http";
import { text } from "node:stream/consumers";

import type * as Observability from "@langwatch/observability";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readImageTree } from "../../gate/image-tree.ts";
import { inProcessUpgrade } from "../../gate/in-process-upgrade.ts";
import {
  currentManagedServers,
  type ImageUpgradeInputs,
  oneReleaseApplier,
  runImageUpgrade,
  withImageUpgradeRunner,
} from "../image-upgrade.ts";
import { upgradeOutcome } from "../upgrade-outcome.ts";
import type * as UpgradeRunnerModule from "../upgrade-runner.ts";
import { createUpgradeRunner } from "../upgrade-runner.ts";

const warn = vi.hoisted(() => vi.fn((_fields: object, _message: string) => undefined));
vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof Observability>();
  const createLogger: typeof actual.createLogger = (...args) =>
    Object.assign(actual.createLogger(...args), { warn });
  return { ...actual, createLogger };
});

const spawned = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  spawn: (command: string, args: string[], options: { env: Record<string, string> }) => {
    spawned(options.env);
    return { once: (event: string, done: (code: number) => void) => event === "close" && done(0) };
  },
}));

vi.mock("../upgrade-runner.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof UpgradeRunnerModule>();
  return { ...actual, createUpgradeRunner: vi.fn(actual.createUpgradeRunner) };
});

describe("given a managed server whose route names the app's own user", () => {
  let server: Server;
  let route: string;
  let applied: number[] = [];
  let asked: string[] = [];
  let isHistoryRefused = false;
  let answersAfterMs = 0;

  /** One upgrade whose history read fails with "the history was read". */
  const upgradeOver = (inputs: Pick<ImageUpgradeInputs, "environment" | "readOnlyTargets">) =>
    runImageUpgrade({
      inputs: {
        ...inputs,
        databaseUrl: "postgresql://127.0.0.1:1/langwatch",
        postgres: { query: () => Promise.reject(new Error("the history was read")) },
        steps: [],
        development: false,
      },
      signal: new AbortController().signal,
    });

  beforeEach(async () => {
    asked = [];
    isHistoryRefused = false;
    answersAfterMs = 0;
    warn.mockClear();
    // The rights check answers 0, and goose's history holds the versions the test names.
    server = createServer(async (request, response) => {
      const query = await text(request);
      asked.push(query);
      if (query.startsWith("CHECK GRANT")) {
        setTimeout(() => response.end("0\n"), answersAfterMs);
        return;
      }
      if (isHistoryRefused) {
        response.writeHead(403, { "x-clickhouse-exception-code": "497" });
        return response.end("Code: 497. DB::Exception: denied. (ACCESS_DENIED)");
      }
      if (query.includes("system.tables")) return response.end('{"present":1}\n');
      return response.end(
        applied.map((version_id) => `${JSON.stringify({ version_id, is_applied: 1 })}\n`).join(""),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No port was bound.");
    route = `http://langwatch_app:pw@127.0.0.1:${address.port}/langwatch`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  describe("when the upgrade runs with no administrator set", () => {
    /** @scenario "The upgrade stops when a managed server's administrator is not set" */
    it("fails by the variable's name before Postgres is read or a server is migrated", async () => {
      const query = vi.fn();

      const outcome = await runImageUpgrade({
        inputs: {
          environment: {
            CLICKHOUSE_URL: "http://127.0.0.1:1/langwatch",
            CLICKHOUSE_URL__acme__org_1: route,
            CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
          },
          databaseUrl: "postgresql://127.0.0.1:1/langwatch",
          postgres: { query },
          steps: [],
          development: false,
        },
        signal: new AbortController().signal,
      });

      expect(outcome).toMatchObject({
        exitCode: 1,
        code: "schema_failed",
        message: expect.stringContaining("CLICKHOUSE_ADMIN_URL__acme__org_1"),
      });
      expect(query).not.toHaveBeenCalled();
    });

    const managedAt = (url: string) => ({
      CLICKHOUSE_URL__acme__org_1: url,
      CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
    });

    /** @scenario "The upgrade stops when a managed server's administrator is not set" */
    it("asks no server for its rights while an image is built", async () => {
      const environment = { ...managedAt(route), BUILD_TIME: "1" };

      await expect(upgradeOver({ environment })).rejects.toThrow("the history was read");
      await currentManagedServers({ environment });

      expect(asked).toEqual([]);
    });

    /** @scenario "The upgrade stops when a managed server's administrator is not set" */
    it("leaves a server that does not answer to the migration, which waits for it", async () => {
      const environment = managedAt("http://app:pw@127.0.0.1:1/langwatch");

      await expect(upgradeOver({ environment })).rejects.toThrow("the history was read");
    });

    /** @scenario "A managed server that is slow to answer does not hide its missing administrator" */
    it("waits longer than a worker does for a server that is slow", async () => {
      answersAfterMs = 6_000;
      const environment = managedAt(route);

      const [alone, worker] = await Promise.allSettled([
        upgradeOver({ environment }),
        upgradeOver({ environment, readOnlyTargets: new Set() }),
      ]);

      expect(alone).toMatchObject({
        value: {
          code: "schema_failed",
          exitCode: 1,
          message: expect.stringContaining("CLICKHOUSE_ADMIN_URL__acme__org_1"),
        },
      });
      expect(worker).toMatchObject({ reason: new Error("the history was read") });
    }, 40_000);

    /** @scenario "The upgrade stops when a managed server's administrator is not set" */
    it("does not take a route it cannot check for a missing administrator", async () => {
      const environment = managedAt(new URL("/lang-watch", route).toString());

      await expect(upgradeOver({ environment })).rejects.toThrow("lang-watch");
    });
  });

  describe("when a worker without its administrator catches another server up", () => {
    const gooseFiles = ["00001_create.sql", "00002_add.sql"];
    const environmentOf = () => ({
      CLICKHOUSE_URL: "http://shared:8123/langwatch",
      CLICKHOUSE_URL__acme__org_1: route,
      CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
      LWQL_PRIVATE_KEY_MAP__acme__org_1: "pushed",
      CLICKHOUSE_URL__beta__org_2: "http://own:8123/langwatch",
    });
    /** Every variable but those that lead to the managed server. */
    const withoutManaged = {
      CLICKHOUSE_URL: "http://shared:8123/langwatch",
      LWQL_PRIVATE_KEY_MAP__acme__org_1: "pushed",
      CLICKHOUSE_URL__beta__org_2: "http://own:8123/langwatch",
    };

    /** @scenario "A worker catches the other servers up without a managed server's administrator" */
    it("only reads the managed server when it is current, and keeps it when it is behind", async () => {
      applied = [1, 2];
      const environment = environmentOf();

      await expect(currentManagedServers({ environment, gooseFiles })).resolves.toEqual({
        readOnlyTargets: new Set(["private:org_1"]),
        environment: withoutManaged,
      });
      expect(warn).toHaveBeenCalledOnce();

      applied = [1];
      const behind = await currentManagedServers({ environment, gooseFiles });
      isHistoryRefused = true;
      const unread = await currentManagedServers({ environment, gooseFiles });

      const kept = { readOnlyTargets: new Set(), environment };
      expect([behind, unread]).toEqual([kept, kept]);
      expect(warn).toHaveBeenCalledOnce();
    });

    /** @scenario "A managed server a worker only reads is recorded as current" */
    it("answers the managed server's history to the ledger and changes nothing on it", async () => {
      applied = [1, 2];
      const applier = oneReleaseApplier({
        inputs: {
          environment: environmentOf(),
          readOnlyTargets: new Set(["private:org_1"]),
          databaseUrl: undefined,
          postgres: { query: vi.fn() },
          steps: [],
          development: false,
        },
      });

      const reports = await applier.catchUpClickHouse?.({
        targets: new Set(["private:org_1"]),
        signal: new AbortController().signal,
      });

      expect(reports).toMatchObject([
        {
          target: "private:org_1",
          ok: true,
          applied: new Set(["clickhouse:00001", "clickhouse:00002"]),
        },
      ]);
      expect(asked.filter((query) => !query.trim().startsWith("SELECT"))).toEqual([]);
    });

    /** @scenario "A worker catches the other servers up without a managed server's administrator" */
    it("goes on to the upgrade history for a server that is only read", async () => {
      const readOnlyTargets = new Set(["private:org_1"]);

      await expect(upgradeOver({ environment: environmentOf(), readOnlyTargets })).rejects.toThrow(
        "the history was read",
      );
    });

    /** @scenario "The upgrade fails when it cannot migrate a server only it can reach" */
    it("tells the runner which servers only this run can migrate", async () => {
      const environment = {
        ...environmentOf(),
        CLICKHOUSE_URL__acme__org_1: "https://app:pw@managed:443/langwatch",
        CLICKHOUSE_ADMIN_URL__acme__org_1: "https://admin:pw@managed:443/langwatch",
      };

      await withImageUpgradeRunner({
        inputs: {
          environment,
          databaseUrl: undefined,
          postgres: { query: vi.fn() },
          steps: [],
          development: false,
        },
        use: async () => undefined,
      });

      expect(vi.mocked(createUpgradeRunner).mock.lastCall?.[0]).toMatchObject({
        administeredTargets: new Set(["private:org_1"]),
      });
    });

    /** What one in-process run is given beside a managed server that holds every migration. */
    async function inputsOf({ admitAtBlockingDone }: { admitAtBlockingDone: boolean }) {
      const { gooseFiles: shipped } = readImageTree({ codeSteps: [] });
      applied = shipped.map((file) => Number.parseInt(file, 10));
      let given: ImageUpgradeInputs | undefined;
      await inProcessUpgrade({
        boot: (use) =>
          use({
            migrationSteps: () => [],
            upcastReader: () => undefined,
            tasks: () => [],
            runListedWork: ({ work }) => work(),
          }),
        databaseUrl: "postgresql://localhost:1/never",
        environment: environmentOf(),
        development: false,
        admitAtBlockingDone,
        run: async ({ inputs }) => {
          given = inputs;
          return upgradeOutcome({ code: "done", message: "upgraded" });
        },
      })();
      return given;
    }

    /** @scenario "A worker catches the other servers up without a managed server's administrator" */
    it("gives a serving worker's run the managed server to read, and a run of its own to change", async () => {
      const serving = await inputsOf({ admitAtBlockingDone: true });
      const alone = await inputsOf({ admitAtBlockingDone: false });

      expect(serving?.environment).toEqual(environmentOf());
      expect(serving?.readOnlyTargets).toEqual(new Set(["private:org_1"]));
      expect(alone?.environment).toEqual(environmentOf());
      expect(alone).not.toHaveProperty("readOnlyTargets");
    });

    /** @scenario "A managed server a worker only reads is recorded as current" */
    it("provisions LangWatchQL on every server but the one that is only read", async () => {
      const serving = await inputsOf({ admitAtBlockingDone: true });

      const provisioning = serving?.reconcilers?.find(({ name }) => name === "langwatchql");
      await provisioning?.run({ signal: new AbortController().signal });

      expect(spawned.mock.lastCall?.[0]).toEqual(withoutManaged);
    });
  });
});
