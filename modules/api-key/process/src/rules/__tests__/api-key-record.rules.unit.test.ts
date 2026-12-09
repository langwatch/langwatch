/**
 * The row a create writes: a scenario run binding only on a key LangWatch minted (ADR-228).
 *
 * @see modules/api-key/specs/scenario-run-key-binding.feature
 */
import { createApiKeyInputSchema } from "@langwatch/api-key-contract";
import { describe, expect, it } from "vitest";

import { createRecord } from "../api-key-record.rules.ts";

const recordOf = ({ isSystemManaged }: { isSystemManaged: boolean }) =>
  createRecord({
    parsed: createApiKeyInputSchema.parse({
      name: "Workflow run",
      organizationId: "org-1",
      bindings: [],
      isSystemManaged,
      scenarioRunId: "scenariorun_1",
      scenarioRunTargetType: "http",
    }),
    lookupId: "lookup-1",
    hashedSecret: "hash",
    grants: [],
    lineage: { userId: null, apiKeyId: null },
  });

describe("createRecord", () => {
  describe("when the create names a scenario run", () => {
    it("writes the run and its target type on a key LangWatch mints", () => {
      expect(recordOf({ isSystemManaged: true })).toMatchObject({
        scenarioRunId: "scenariorun_1",
        scenarioRunTargetType: "http",
      });
    });

    /** @scenario "A customer's key never carries a scenario run binding" */
    it("writes no run on any other key", () => {
      expect(recordOf({ isSystemManaged: false })).toMatchObject({
        scenarioRunId: null,
        scenarioRunTargetType: null,
      });
    });
  });
});
