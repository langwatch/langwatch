/**
 * @vitest-environment node
 * The two upgrade steps the Strict free allowance needs before its flag goes on: billing re-sends
 * every usage-billed fact, and data-privacy rebuilds its spend total from its own event log.
 * Spec: modules/data-privacy/specs/pii-strict-free-allowance.feature
 */
import { migrationStepsOverMemory } from "@langwatch/process";
import {
  isDeclaredMigrationStep,
  type MigrationStep,
  type TenantMigrationStep,
} from "@langwatch/upgrade/step";
import { beforeAll, describe, expect, it } from "vitest";

import { processModules } from "../process-modules.generated.ts";

const FIRST_USAGE_BILLING_STEP = "billing:record-usage-billing-catch-up";
const PII_USAGE_BILLING_STEP = "billing:record-usage-billing-catch-up-for-pii";
const SPEND_TOTAL_REPLAY_STEP = "data-privacy:replay-pii-redaction-spend-totals";

describe("given the worker's installed modules", () => {
  let steps: readonly (MigrationStep | TenantMigrationStep)[] = [];

  beforeAll(async () => {
    steps = await migrationStepsOverMemory({
      name: "pii-strict-free-allowance-steps",
      modules: processModules,
      environment: {
        NODE_ENV: "production",
        BASE_HOST: "http://langwatch.invalid",
        API_KEY_PEPPER: "pii-strict-free-allowance-steps",
      },
      isMigrationStep: isDeclaredMigrationStep,
    });
  });

  describe("when they list their upgrade steps", () => {
    /** @scenario "A second usage-billing catch-up step is declared beside the first" */
    it("declares a second background usage-billing catch-up beside the first", () => {
      const ids = steps.map((step) => step.id);

      expect(ids).toContain(FIRST_USAGE_BILLING_STEP);
      expect(steps.find((step) => step.id === PII_USAGE_BILLING_STEP)).toMatchObject({
        kind: "data",
        mode: "background",
        needsOldWritersGone: true,
      });
    });

    /** @scenario "The spend total has a background replay step, so spend before this shipped counts" */
    it("declares a background replay of the spend total lane", () => {
      expect(steps.find((step) => step.id === SPEND_TOTAL_REPLAY_STEP)).toMatchObject({
        kind: "data",
        mode: "background",
      });
    });
  });
});
