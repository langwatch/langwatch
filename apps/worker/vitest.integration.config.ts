import { withdrawWorkerCountOverride } from "@langwatch/test-harness/integration-file-concurrency";
import { defineConfig } from "vitest/config";

// The live suites share one Redis queue: two at once take each other's jobs.
withdrawWorkerCountOverride(process.env);

/**
 * This application's integration lane: every `*.integration.test.ts` under
 * `src/`, the complement of what `vitest.config.ts` excludes.
 */

/*
 * WHAT IT NEEDS: a build toolchain, and Postgres at `LANGWATCH_TEST_DATABASE_URL`
 * for the suites that name it. A file added here that reaches a datastore says
 * so rather than relying on a repository-wide rule to notice.
 */
export default defineConfig({
  test: {
    fsModuleCache: true,
    environment: "node",
    globalSetup: ["./src/__tests__/worker-template-database.global-setup.ts"],
    include: ["src/**/*.integration.test.ts"],
    fileParallelism: false,
    // One process runs every suite, so the worker's modules load once and one database is upgraded.
    isolate: false,
    pool: "forks",
    testTimeout: 120_000,
    hookTimeout: 120_000,
    teardownTimeout: 30_000,
  },
});
