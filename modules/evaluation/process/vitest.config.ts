import { defineModuleVitestConfig } from "@langwatch/vitest-config";
import { configDefaults } from "vitest/config";

export default defineModuleVitestConfig({
  kind: "node",
  isolate: true,
  // Reads the whole process's request counters from zero, which other files' requests raise.
  alsoIsolate: ["**/langevals-request-count.service.unit.test.ts"],
  test: {
    include: ["src/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "**/*.integration.test.ts"],
  },
});
