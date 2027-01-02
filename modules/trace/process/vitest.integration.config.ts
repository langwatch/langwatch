import { defineModuleVitestConfig } from "@langwatch/vitest-config";

/**
 * Integration lane (ClickHouse optional, datastore-free tests included).
 * Glob include to follow file renames. The launcher's VITEST_MAX_WORKERS outranks fileParallelism,
 * so two files run at once: one that stops merges does so on tables of its own.
 */
export default defineModuleVitestConfig({
  kind: "node",
  // The files that mock modules run isolated; the others share a worker's modules.
  isolate: true,
  test: {
    include: ["src/**/*.integration.test.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    teardownTimeout: 30_000,
  },
});
