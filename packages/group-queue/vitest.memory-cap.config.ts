import { defineConfig } from "vitest/config";

/**
 * The memory-cap suite, a script of its own that never runs beside the integration one: it
 * lowers the Redis server's `maxmemory`, which would refuse every other suite's writes while
 * it is low (specs/memory-cap-script-flags.feature).
 */
export default defineConfig({
  test: {
    include: ["src/__tests__/memory-cap-script-flags.integration.test.ts"],
    pool: "forks",
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
