import { defineModuleVitestConfig } from "@langwatch/vitest-config";

// Integration lane for .integration.test.ts; needs Postgres for real statistics.
export default defineModuleVitestConfig({
  kind: "node",
  // The files that mock modules run isolated; the others share a worker's modules.
  isolate: true,
  test: {
    include: ["src/**/*.integration.test.ts", "src/**/*.contract.test.ts"],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 180_000,
    teardownTimeout: 30_000,
  },
});
