/**
 * @vitest-environment node
 *
 * A workflow or code evaluator's own input names must be mapped before an online evaluation saves.
 * @see modules/monitor/specs/monitor-custom-evaluator-inputs.feature
 */
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import { MonitorService } from "../../services/monitor.service.ts";
import { createMonitorTestApp } from "./monitor.fixture.ts";

const projectId = "project-1";
const caller = { type: "user", id: "user_ada" } as const;

async function harness() {
  const { evaluators, evaluatorId } = await codeEvaluator();
  const app = createMonitorTestApp({ evaluatorApi: evaluators });
  return { app, evaluatorId, evaluators };
}

async function codeEvaluator() {
  const evaluators = evaluatorOverMemory();
  const created = await evaluators.create({
    id: "evaluator_code",
    projectId,
    name: "Tool use judge",
    type: "code",
    config: {
      code: "def evaluate(user_question, tools_usage):\n    return {'score': 1}",
      inputs: [
        { identifier: "user_question", type: "str" },
        { identifier: "tools_usage", type: "str" },
      ],
      outputs: [{ identifier: "score", type: "float" }],
    },
    caller,
  });
  return { evaluators, evaluatorId: created.id };
}

const base = {
  projectId,
  name: "Tool use",
  checkType: "code/evaluator_code",
  preconditions: [],
  parameters: {},
  sample: 1,
  executionMode: "ON_MESSAGE" as const,
};

const fullMapping = {
  mapping: {
    user_question: { source: "input" },
    tools_usage: { source: "output" },
  },
  expansions: [],
};

describe("given a code evaluator whose inputs are user_question and tools_usage", () => {
  describe("when an online evaluation is saved with an empty mapping and no statement", () => {
    /** @scenario Saving an online evaluation with an empty mapping on a custom evaluator is refused */
    it("refuses the save naming both inputs and stores nothing", async () => {
      const { app, evaluatorId } = await harness();

      await expect(
        app.create({ ...base, evaluatorId, mappings: { mapping: {}, expansions: [] } }),
      ).rejects.toMatchObject({
        code: "monitor_evaluator_inputs_unmapped",
        meta: { fields: ["user_question", "tools_usage"] },
      });
      expect(await app.list({ projectId })).toEqual([]);
    });
  });

  describe("when an online evaluation maps both inputs", () => {
    /** @scenario An online evaluation that maps every custom input is saved */
    it("saves it with that mapping", async () => {
      const { app, evaluatorId } = await harness();

      const created = await app.create({ ...base, evaluatorId, mappings: fullMapping });

      expect(Object.keys(created.mappings?.mapping ?? {})).toEqual([
        "user_question",
        "tools_usage",
      ]);
    });
  });

  describe("when an online evaluation maps only user_question", () => {
    /** @scenario A mapping that names some inputs is saved */
    it("saves it, leaving the run to read the version it is pinned to", async () => {
      const { app, evaluatorId } = await harness();

      const created = await app.create({
        ...base,
        evaluatorId,
        mappings: { mapping: { user_question: { source: "input" } }, expansions: [] },
      });

      expect(Object.keys(created.mappings?.mapping ?? {})).toEqual(["user_question"]);
    });
  });

  describe("when a saved online evaluation is updated to an empty mapping", () => {
    /** @scenario Updating an online evaluation to an empty mapping is refused the same way */
    it("refuses the update", async () => {
      const { app, evaluatorId } = await harness();
      const created = await app.create({ ...base, evaluatorId, mappings: fullMapping });

      await expect(
        app.patch({
          id: created.id,
          projectId,
          changes: { mappings: { mapping: {}, expansions: [] } },
        }),
      ).rejects.toMatchObject({ code: "monitor_evaluator_inputs_unmapped" });
    });
  });
});

describe("given a statement-based online evaluation on that code evaluator", () => {
  describe("when it is saved with an empty mapping", () => {
    /** @scenario A statement-based online evaluation is not asked for a mapping */
    it("saves it, because the statement selects the variables", async () => {
      const { evaluators, evaluatorId } = await codeEvaluator();
      const service = MonitorService.create({
        repository: MemoryMonitorRepository.create(),
        evaluators,
        featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
        users: createApiFixture<UserApi>({ getProfiles: async () => [] }),
        privacy: {
          getPiiEvaluationAccess: async () => ({ kind: "available" }),
          getPiiCheckTerms: async () => ({
            terms: { kind: "charged", by: "checks_price", since: 0 },
            monthlyMaximumNanoUsd: null,
            usedNanoUsd: 0,
            pausedUntil: null,
          }),
        },
        generateId: () => "monitor_statement",
      });

      const created = await service.create({
        ...base,
        evaluatorId,
        mappings: { mapping: {}, expansions: [] },
        query: "SELECT input AS user_question, output AS tools_usage FROM traces",
      });

      expect(created.id).toBe("monitor_statement");
    });
  });
});
