import { defineModuleVitestConfig } from "@langwatch/vitest-config";

/**
 * Integration lane: `*.integration.test.ts` under `src/`, excluded from the
 * unit lane. Needs Postgres, at `DATABASE_URL` — the workbench persistence
 * and execution-data service suites assert against real rows.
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
