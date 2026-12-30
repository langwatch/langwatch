import { moduleVitestTestOptions } from "@langwatch/vitest-config";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // ONE zod instance across the packages this suite loads
    // (@langwatch/scenario resolves its own copy otherwise): zod
    // instanceof-checks its own classes, so a second physical copy silently
    // mis-parses a manifest payload schema.
    dedupe: ["zod"],
  },
  test: moduleVitestTestOptions({
    kind: "node",
    test: {
      // Scenarios are slow (LLM judge + simulator + multi-tool flows), and a single turn may
      // legitimately work for up to TURN_STREAM_TIMEOUT_MS (langy-agent.ts), which is 1500s.
      // runScenarioAndLog replays the whole scenario once on a transient infrastructure failure,
      // so the three-turn optimisation scenarios need six turn windows: 6 x 1500s = 9_000_000 ms.
      testTimeout: 9_000_000,
      // The dogfood beforeAll runs both seeders: seedNavigablePrompt allows three
      // attempts at 20s each and seedFailingApplicationTraces polls to a 45s
      // deadline, so a 30s hook budget aborts every scenario in that file before
      // a single turn runs.
      hookTimeout: 180_000,
      // resetEvaluationResources deletes every monitor and non-seeded evaluator
      // in the project, so two scenario files running at once delete each
      // other's resources. The suite runs one file at a time.
      fileParallelism: false,
    },
  }),
});
