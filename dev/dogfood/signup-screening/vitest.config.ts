import { defineConfig } from "vitest/config";

// Standalone like langy: the tests read the question file and the model catalogue, never the network.
export default defineConfig({
  test: {
    fsModuleCache: true,
    environment: "node",
    watch: false,
    include: ["src/**/*.test.ts"],
  },
});
