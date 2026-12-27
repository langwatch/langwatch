/**
 * @vitest-environment node
 * One evaluator type's runs per project: the cap on projects and how the answer says it was hit.
 * Spec: modules/evaluation/specs/evaluator-platform-usage.feature
 */
import { EVALUATOR_PROJECT_USAGE_MAX_PROJECTS } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import {
  MonitorPerformanceRepository,
  type EvaluatorProjectUsageRow,
  type EvaluatorProjectUsageRowQuery,
} from "../../../../repositories/monitor-performance.repository.ts";
import { EvaluatorOutcomeService } from "../evaluator-outcome.service.ts";

/** Answers as many projects as it holds, up to the limit it is asked for. */
class ProjectRowsRepository extends MonitorPerformanceRepository {
  constructor(private readonly projects: number) {
    super();
  }

  findBuckets(): never {
    throw new Error("not read by this suite");
  }

  findLastRunRows(): never {
    throw new Error("not read by this suite");
  }

  findOutcomeRows(): never {
    throw new Error("not read by this suite");
  }

  findOnlineRunTallies(): never {
    throw new Error("not read by this suite");
  }

  findTypeUsageRows(): never {
    throw new Error("not read by this suite");
  }

  findTypeVersionRows(): never {
    throw new Error("not read by this suite");
  }

  async findTypeProjectRows(
    input: EvaluatorProjectUsageRowQuery,
  ): Promise<EvaluatorProjectUsageRow[]> {
    return Array.from({ length: Math.min(this.projects, input.limit) }, (_, index) => ({
      tenantId: `project_${String(index).padStart(5, "0")}`,
      runs: 1,
      errors: 0,
      lastRunAt: 0,
      evaluators: [],
    }));
  }
}

const countFor = (projects: number) =>
  EvaluatorOutcomeService.create({
    repository: new ProjectRowsRepository(projects),
  }).countEvaluatorRunsByProject({ evaluatorType: "presidio/pii_detection", since: 0, until: 1 });

describe("given one evaluator type's runs per project", () => {
  describe("when more projects ran it than the cap", () => {
    /** @scenario "More projects than the cap mark the per-project answer truncated" */
    it("answers the cap's worth of projects, truncated", async () => {
      const answer = await countFor(EVALUATOR_PROJECT_USAGE_MAX_PROJECTS + 5);

      expect(answer.projects).toHaveLength(EVALUATOR_PROJECT_USAGE_MAX_PROJECTS);
      expect(answer.truncated).toBe(true);
    });
  });

  describe("when exactly the cap's worth of projects ran it", () => {
    it("answers them all, not truncated", async () => {
      const answer = await countFor(EVALUATOR_PROJECT_USAGE_MAX_PROJECTS);

      expect(answer.projects).toHaveLength(EVALUATOR_PROJECT_USAGE_MAX_PROJECTS);
      expect(answer.truncated).toBe(false);
    });
  });
});
