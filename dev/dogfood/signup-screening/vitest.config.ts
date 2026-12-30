import { defineConfig } from "vitest/config";

// Standalone like langy: the tests read the platform's model catalogue as data, never the network.
export default defineConfig({
  test: {
    fsModuleCache: true,
    environment: "node",
    watch: false,
    include: ["src/**/*.test.ts"],
  },
});
