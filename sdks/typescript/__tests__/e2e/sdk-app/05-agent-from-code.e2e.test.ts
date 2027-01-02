// @vitest-environment node

/**
 * Leg 5 — an agent that lives in the application's own code answers a judged
 * simulation run: it connects, a scenario in a suite targets it, and the run
 * reaches a terminal status with the handler having been called.
 */
import { afterAll, describe, expect, it } from "vitest";

import { type LangWatch } from "../../../dist";
import { connectAgent, type ConnectedAgent } from "../../../dist/agent";
import {
  JOURNEY_MODEL,
  NO_PROVIDER_REASON,
  RUN_BUDGET_MS,
  client,
  hasModelProviderKey,
  pollUntil,
  spendingLimitRefusal,
  unique,
} from "./support/journey";

const TERMINAL = ["SUCCESS", "FAILED", "ERROR", "CANCELLED", "STALLED"];

describe("given an agent defined in the application's own code", () => {
  const langwatch: LangWatch = client();
  const agents: ConnectedAgent<Record<string, never>>[] = [];

  afterAll(async () => {
    await Promise.all(agents.map((agent) => agent.disconnect().catch(() => undefined)));
  });

  describe("when a test suite runs a scenario against it", () => {
    // @scenario "An agent defined in code is reachable and answers a simulation run"
    it.skipIf(!hasModelProviderKey())(
      `reaches a terminal run status and the handler was called (${NO_PROVIDER_REASON} skips this)`,
      async (context) => {
        process.env.LANGWATCH_AGENT_TRANSPORT = "http";
        const name = unique("sdk-app-agent");
        let calls = 0;

        agents.push(
          // The SDK stays offline when CI is set, so a CI run opts in explicitly.
          connectAgent({ name, environment: "development", enabled: true }, async () => {
            calls += 1;
            return "LangWatch watches what your language models do.";
          }),
        );

        const connected = await pollUntil({
          what: `the connected agent ${name}`,
          read: async () => {
            const listed = await langwatch.agents.list({ limit: 100 });
            return listed.data.find((each) => each.name === name) ?? null;
          },
          timeoutMs: 60_000,
        });

        const suite = await langwatch.testSuites.create({ name: unique("sdk-app-suite") });
        const scenario = await langwatch.scenarios.create({
          name: unique("sdk-app-scenario"),
          situation: "A customer asks what LangWatch does.",
          criteria: ["The agent says what LangWatch does"],
          simulatorModel: JOURNEY_MODEL,
          judgeModel: JOURNEY_MODEL,
          testSuiteId: suite.id,
        });

        const run = await langwatch.testSuites.run(suite.id, {
          targets: [{ type: "connected", referenceId: connected.id }],
        });
        expect(run.scheduled).toBe(true);
        expect(run.items.length).toBeGreaterThan(0);

        const scenarioRunId = run.items[0]!.scenarioRunId;
        const finished = await pollUntil({
          what: `a terminal status for simulation run ${scenarioRunId}`,
          read: async () => {
            const found = await langwatch.simulationRuns.get(scenarioRunId);
            return TERMINAL.includes(found.status) ? found : null;
          },
          timeoutMs: RUN_BUDGET_MS,
          intervalMs: 5_000,
        });

        expect(finished.scenarioId).toBe(scenario.id);
        expect(TERMINAL).toContain(finished.status);
        const refusal = spendingLimitRefusal(finished.results?.error);
        if (calls === 0 && refusal) {
          console.warn(`Skipped, the model was refused: ${refusal}`);
          context.skip(refusal);
        }
        expect(
          calls,
          `the run ended ${finished.status}: ${finished.results?.error}`,
        ).toBeGreaterThan(0);
      },
      RUN_BUDGET_MS + 120_000,
    );
  });
});
