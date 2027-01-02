import { defineModuleVitestConfig } from "@langwatch/vitest-config";

/** Integration lane for *.integration.test.ts; needs Postgres at DATABASE_URL. */
export default defineModuleVitestConfig({
  kind: "node",
  // The files that mock modules run isolated; the others share a worker's modules.
  isolate: true,
  test: {
    environment: "node",
    include: ["src/**/*.integration.test.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    teardownTimeout: 30_000,
  },
});
