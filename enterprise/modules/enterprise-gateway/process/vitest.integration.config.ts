import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

/** The integration lane: what `vitest.config.ts` excludes. Needs Postgres. */
export default defineConfig({
  resolve: {
    alias: {
      "@langwatch/enterprise-gateway-contract": fileURLToPath(
        new URL("../contract/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    fsModuleCache: true,
    environment: "node",
    include: ["src/**/*.integration.test.ts"],
    pool: "forks",
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    teardownTimeout: 30_000,
  },
});
