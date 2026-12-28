import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as NodeDeps from "../../src/services/node-deps.ts";

const execCalls: {
  bin: string;
  args: string[];
  env?: Record<string, string | undefined>;
  timeout?: number;
  cwd?: string;
}[] = [];
const spawnedEnvs: Record<string, Record<string, string | undefined>> = {};
let appRootDir = "";

vi.mock("../../src/services/_pipe-to-bus.ts", () => ({
  execAndPipe: vi.fn(
    async ({
      bin,
      args,
      options,
    }: {
      bin: string;
      args: string[];
      options?: {
        cwd?: string;
        env?: Record<string, string | undefined>;
        timeout?: number;
      };
    }) => {
      execCalls.push({
        bin,
        args,
        env: options?.env,
        ...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
        ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
      });
    },
  ),
}));

vi.mock("../../src/services/spawn.ts", () => ({
  supervise: vi.fn(
    ({ spec }: { spec: { name: string; env: Record<string, string | undefined> } }) => {
      spawnedEnvs[spec.name] = spec.env;
      return { name: spec.name, pid: 1, stop: async () => {} };
    },
  ),
}));

vi.mock("../../src/services/health.ts", () => ({
  httpGetCheck: () => async () => true,
  pollUntilHealthy: async () => ({ ok: true }),
}));

vi.mock("../../src/services/app-dir.ts", () => ({
  appRoot: () => appRootDir,
}));

vi.mock("../../src/services/node-deps.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof NodeDeps>()),
  locateBackendDir: () => join(appRootDir, "apps", "backend"),
  locateTasksDir: () => join(appRootDir, "apps", "tasks"),
}));

const { startLangwatch } = await import("../../src/services/langwatch.ts");
const { startNlpgo } = await import("../../src/services/nlpgo.ts");
const { ensureTiktokenEncodings } = await import("../../src/services/offline-defaults.ts");

const bus = { emit: () => {} } as never;
let home: string;

function ctx() {
  return {
    ports: {
      langwatch: 5560,
      workerHealth: 5565,
      backend: 5566,
      nlp: 5561,
      postgres: 6560,
      clickhouseHttp: 6562,
    },
    paths: { root: home, bin: join(home, "bin"), logs: join(home, "logs") },
    predeps: {
      aigateway: { resolvedPath: "/usr/bin/service", version: "x", preInstalled: false },
    },
    envFile: join(home, ".env"),
    version: "test",
    userEnv: {},
  } as never;
}

const OVERRIDABLE_KEYS = ["CHECKPOINT_DISABLE", "TIKTOKENS_PATH", "LANGWATCH_MODEL_CATALOG_DIR"];

beforeEach(() => {
  execCalls.length = 0;
  for (const key of Object.keys(spawnedEnvs)) delete spawnedEnvs[key];
  home = mkdtempSync(join(tmpdir(), "lw-offline-"));
  appRootDir = join(home, "app");
  for (const app of ["api", "backend", "worker", "tasks"]) {
    mkdirSync(join(appRootDir, "apps", app, "node_modules"), {
      recursive: true,
    });
  }
  // An ambient export on a dev shell or CI runner would mask the defaults.
  for (const key of OVERRIDABLE_KEYS) delete process.env[key];
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("outbound defaults in the service env", () => {
  // One process hosts the api and the workers, so one spawned env covers both.
  describe("when the launcher starts the app and the workers", () => {
    /** @scenario The app and the workers turn off Prisma's version check */
    it("turns off Prisma's version check in the backend process", async () => {
      await startLangwatch(ctx(), bus, {});

      expect(spawnedEnvs.langwatch?.CHECKPOINT_DISABLE).toBe("1");
    });

    /** @scenario The app and the workers read tokenizer files from disk */
    it("points the backend process at the tokenizer cache", async () => {
      await startLangwatch(ctx(), bus, {});

      expect(spawnedEnvs.langwatch?.TIKTOKENS_PATH).toBe(join(home, "cache", "tiktoken-encodings"));
    });
  });

  describe("when the launcher starts nlpgo", () => {
    /** @scenario nlpgo reads the model catalog the app ships with */
    it("points nlpgo at the app's model catalog", async () => {
      await startNlpgo(ctx(), bus, {});

      expect(spawnedEnvs.nlpgo?.LANGWATCH_MODEL_CATALOG_DIR).toBe(
        join(appRootDir, "modules", "model-provider", "contract", "src", "catalog"),
      );
    });
  });

  describe("when the prebuilt app shipped the tokenizer files", () => {
    /** @scenario "The tokenizer files arrive with the app" */
    it("points the backend at the app's own copies", async () => {
      mkdirSync(join(appRootDir, "tiktoken"), { recursive: true });

      await startLangwatch(ctx(), bus, {});

      expect(spawnedEnvs.langwatch?.TIKTOKENS_PATH).toBe(join(appRootDir, "tiktoken"));
    });
  });

  describe("when the user's .env sets a value", () => {
    /** @scenario A value in the user's .env overrides a default */
    it("passes the user's value through", async () => {
      const userEnv = {
        TIKTOKENS_PATH: "/srv/tiktoken",
        LANGWATCH_MODEL_CATALOG_DIR: "/srv/catalog",
      };
      await startLangwatch(ctx(), bus, userEnv);
      await startNlpgo(ctx(), bus, userEnv);

      expect(spawnedEnvs.langwatch?.TIKTOKENS_PATH).toBe("/srv/tiktoken");
      expect(spawnedEnvs.nlpgo?.LANGWATCH_MODEL_CATALOG_DIR).toBe("/srv/catalog");
    });

    /** @scenario Prisma's version check stays off whatever the user's .env says */
    it("keeps Prisma's version check off", async () => {
      const userEnv = { CHECKPOINT_DISABLE: "0" };
      await startLangwatch(ctx(), bus, userEnv);

      expect(spawnedEnvs.langwatch?.CHECKPOINT_DISABLE).toBe("1");
    });
  });
});

describe("tokenizer files for the app", () => {
  function fakeApp(files: string[]) {
    const workerDir = join(appRootDir, "modules", "trace", "process");
    mkdirSync(workerDir, { recursive: true });
    writeFileSync(join(workerDir, "package.json"), "{}");
    const tiktoken = join(workerDir, "node_modules", "tiktoken");
    mkdirSync(tiktoken, { recursive: true });
    writeFileSync(join(tiktoken, "package.json"), JSON.stringify({ name: "tiktoken" }));
    writeFileSync(
      join(tiktoken, "registry.json"),
      JSON.stringify(
        Object.fromEntries(
          files.map((file) => [file, { load_tiktoken_bpe: `https://example.test/enc/${file}` }]),
        ),
      ),
    );
    return workerDir;
  }

  describe("when the cache holds every file the registry names", () => {
    /** @scenario The tokenizer files are downloaded once at install time */
    it("downloads nothing", async () => {
      fakeApp(["a.tiktoken", "b.tiktoken"]);
      const cache = join(home, "cache", "tiktoken-encodings");
      mkdirSync(cache, { recursive: true });
      writeFileSync(join(cache, "a.tiktoken"), "x");
      writeFileSync(join(cache, "b.tiktoken"), "x");

      await ensureTiktokenEncodings({ paths: { root: home }, bus, appRootDir });

      expect(execCalls).toEqual([]);
    });
  });

  describe("when the cache misses a file", () => {
    /** @scenario A missing tokenizer file is downloaded at install time */
    it("runs the download script from the trace module into the cache", async () => {
      const workerDir = fakeApp(["a.tiktoken", "b.tiktoken"]);
      const cache = join(home, "cache", "tiktoken-encodings");
      mkdirSync(cache, { recursive: true });
      writeFileSync(join(cache, "a.tiktoken"), "x");

      await ensureTiktokenEncodings({ paths: { root: home }, bus, appRootDir });

      expect(execCalls).toEqual([
        {
          bin: process.execPath,
          args: [join(appRootDir, "dev", "scripts", "download-tiktoken-encodings.mjs"), cache],
          env: undefined,
          cwd: workerDir,
          timeout: 300_000,
        },
      ]);
    });
  });
});

describe("tokenizer files shipped with the prebuilt app", () => {
  describe("when the app tree holds the tokenizer directory", () => {
    /** @scenario "The tokenizer files arrive with the app" */
    it("downloads nothing at first start", async () => {
      const traceDir = join(appRootDir, "modules", "trace", "process");
      const tiktoken = join(traceDir, "node_modules", "tiktoken");
      mkdirSync(tiktoken, { recursive: true });
      writeFileSync(join(traceDir, "package.json"), "{}");
      writeFileSync(join(tiktoken, "package.json"), JSON.stringify({ name: "tiktoken" }));
      writeFileSync(
        join(tiktoken, "registry.json"),
        JSON.stringify({ a: { load_tiktoken_bpe: "https://example.test/enc/a.tiktoken" } }),
      );
      mkdirSync(join(appRootDir, "tiktoken"), { recursive: true });
      writeFileSync(join(appRootDir, "tiktoken", "a.tiktoken"), "x");

      await ensureTiktokenEncodings({ paths: { root: home }, bus, appRootDir });

      expect(execCalls).toEqual([]);
    });
  });
});
