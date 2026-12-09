/**
 * A stored SimulationSuite row reads through the strict row schemas with the new column.
 * Spec: modules/suite/specs/suite-run-one-at-a-time.feature
 */
import { scenarioTestSuiteSchema } from "@langwatch/scenario-contract";
import { suiteSchema } from "@langwatch/suite-contract";
import { describe, expect, it } from "vitest";

const createdAt = new Date("2026-12-01T00:00:00.000Z");

/** The columns every SimulationSuite row holds, as Prisma reads them. */
const sharedColumns = {
  id: "suite_1",
  projectId: "project_1",
  name: "Checkout",
  slug: "checkout",
  description: null,
  scenarioIds: ["scenario_1"],
  targets: [],
  repeatCount: 1,
  labels: [],
  simulatorModel: null,
  judgeModel: null,
  traceQuietPeriodMs: null,
  traceWaitTimeoutMs: null,
  scope: null,
  archivedAt: null,
  createdAt,
  updatedAt: createdAt,
};

const testSuiteRow = {
  ...sharedColumns,
  kind: "test_suite",
  fields: null,
  evaluators: null,
  templateId: null,
  templateVersion: null,
};

describe("a stored SimulationSuite row", () => {
  describe.each([true, false])("given it carries runOneAtATime %s", (runOneAtATime) => {
    /** @scenario "A stored plan or test suite row reads with the setting on or off" */
    it("reads as a test suite without a refusal", () => {
      const testSuite = scenarioTestSuiteSchema.parse({ ...testSuiteRow, runOneAtATime });

      expect(testSuite.runOneAtATime).toBe(runOneAtATime);
    });

    /** @scenario "A stored plan or test suite row reads with the setting on or off" */
    it("reads as a run plan with the setting it holds", () => {
      const plan = suiteSchema.parse({ ...sharedColumns, kind: "run_plan", runOneAtATime });

      expect(plan.runOneAtATime).toBe(runOneAtATime);
    });
  });

  describe("given it was stored before the column existed", () => {
    /** @scenario "A stored plan or test suite row reads with the setting on or off" */
    it("still reads, as a plan that runs everything at once", () => {
      const plan = suiteSchema.parse({ ...sharedColumns, kind: "run_plan" });

      expect(plan.runOneAtATime ?? false).toBe(false);
      expect(() => scenarioTestSuiteSchema.parse(testSuiteRow)).not.toThrow();
    });
  });
});
