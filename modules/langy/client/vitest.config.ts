import { defineModuleVitestConfig } from "@langwatch/vitest-config";

export default defineModuleVitestConfig({
  kind: "jsdom",
  isolate: true,
  // A defined browser-host slice cannot be undefined,
  // so the no-Langy case needs its own module state.
  alsoIsolate: ["src/__tests__/use-floating-langy-at-open.absent.integration.test.ts"],
  test: { watch: false },
});
