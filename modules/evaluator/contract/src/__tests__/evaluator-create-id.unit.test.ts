/**
 * A caller never names the id of an evaluator it creates or copies.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import { describe, expect, it } from "vitest";

import {
  evaluatorApiCopyInputSchema,
  evaluatorApiCreateInputSchema,
} from "../evaluator.schemas.ts";

const TAKEN = "evaluator_the_move_needs";

describe("the evaluator create and copy inputs", () => {
  /** @scenario "A member cannot create an evaluator under the id the move derives" */
  it("drops a sent id and generates one", () => {
    const created = evaluatorApiCreateInputSchema.parse({
      id: TAKEN,
      projectId: "project_a",
      name: "Mine",
      type: "evaluator",
      config: {},
    });
    const copied = evaluatorApiCopyInputSchema.parse({
      evaluatorId: "evaluator_source",
      projectId: "project_a",
      sourceProjectId: "project_b",
      newEvaluatorId: TAKEN,
    });

    expect(created.id).toMatch(/^evaluator_/);
    expect(created.id).not.toBe(TAKEN);
    expect(copied.newEvaluatorId).toMatch(/^evaluator_/);
    expect(copied.newEvaluatorId).not.toBe(TAKEN);
  });
});
