/**
 * @vitest-environment node
 *
 * The Agent Testing addresses the platform hands out.
 *
 * @see specs/features/agent-testing/page-structure.feature
 */
import { describe, expect, it } from "vitest";

import {
  batchRunPath,
  scenarioEditorPath,
  scenarioRunPath,
  scenarioSetPath,
  suitePath,
} from "../platform-path.ts";

describe("the addresses the platform hands out", () => {
  /** @scenario "The addresses the platform hands out are Agent Testing addresses" */
  it("lists a set a code run writes into as a plan of its own", () => {
    expect(scenarioSetPath({ scenarioSetId: "python-examples" })).toBe(
      "/agent-testing/results/external:python-examples",
    );
  });

  it("keeps the set prefix readable and encodes only the id", () => {
    expect(scenarioSetPath({ scenarioSetId: "a b/c" })).toBe(
      "/agent-testing/results/external:a%20b%2Fc",
    );
  });

  it("opens the platform's own set on the results list, under its plans", () => {
    expect(scenarioSetPath({ scenarioSetId: "__internal__project_1__on-platform-scenarios" })).toBe(
      "/agent-testing/results",
    );
  });

  it("names a batch under the plan of its set, the address the scenario library composes", () => {
    expect(batchRunPath({ scenarioSetId: "python-examples", batchRunId: "batch_1" })).toBe(
      "/agent-testing/results/external:python-examples/batch_1",
    );
  });

  it("names no batch for the platform's own set, which the results list reads none of", () => {
    expect(
      batchRunPath({
        scenarioSetId: "__internal__project_1__on-platform-scenarios",
        batchRunId: "batch_1",
      }),
    ).toBe("/agent-testing/results");
  });

  /** @scenario A simulation run's address opens the run's own detail drawer */
  /** @scenario Every run gets a precise address, even when its set is unknown */
  it("opens a run in the run detail drawer over the results", () => {
    // The call takes only the run id: no set is resolved, so every run gets
    // a precise drawer address whether or not its set is known.
    expect(scenarioRunPath({ scenarioRunId: "run?1&2" })).toBe(
      "/agent-testing/results?drawer.open=scenarioRunDetail&drawer.scenarioRunId=run%3F1%262",
    );
  });

  it("opens a scenario in the case editor over the scenarios", () => {
    expect(scenarioEditorPath({ scenarioId: "scenario_1" })).toBe(
      "/agent-testing?drawer.open=agentTestingCaseEditor&drawer.scenarioId=scenario_1",
    );
  });

  it("opens a run plan on its results and a test suite on its own page", () => {
    expect(suitePath({ slug: "nightly", kind: "run_plan" })).toBe("/agent-testing/results/nightly");
    expect(suitePath({ slug: "checkout", kind: "test_suite" })).toBe(
      "/agent-testing/suites/checkout",
    );
  });
});
