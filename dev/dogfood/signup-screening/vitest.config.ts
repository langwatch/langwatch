import { defineConfig } from "vitest/config";

// Standalone like langy: the tests read the rows and the question file, never the network.
export default defineConfig({
  test: {
    fsModuleCache: true,
    environment: "node",
    watch: false,
    include: ["src/**/*.test.ts"],
  },
});
