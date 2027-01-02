import { defineModuleVitestConfig } from "@langwatch/vitest-config";

export default defineModuleVitestConfig({
  kind: "node",
  isolate: true,
  // Better Auth counts requests in one store per process, so a file sharing it meets the limit.
  alsoIsolate: ["**/http.better-auth.channel.ts"],
  test: {
    include: ["src/**/*.test.ts"],
  },
});
