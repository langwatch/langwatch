/**
 * The move's evaluator id when an evaluator created before this release already holds a derived
 * id: every pass walks the same derived ids and lands on the same one, up to a cap.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import type { Evaluator } from "@langwatch/evaluator-contract";
import { getEnvironment } from "@langwatch/ksuid";
import { describe, expect, it } from "vitest";

import {
  TOPIC_MOVE_EVALUATOR_ID_ATTEMPTS,
  TOPIC_MOVE_EVALUATOR_SLUG,
  topicMoveObjectId,
} from "../../rules/topic-move.rules.ts";
import { assigned, harness, PROJECT, type TopicMoveHarness } from "./topic-move.fixture.ts";

/** The evaluator id the move derives for the project at `index` of its walk. */
const derived = (index: number) =>
  topicMoveObjectId({
    resource: "evaluator",
    projectId: PROJECT,
    environment: getEnvironment(),
    index,
  });

/** An evaluator an older release created under `id`, in another project unless named. */
function held(h: TopicMoveHarness, id: string, patch: Partial<Evaluator> = {}): void {
  h.evaluators.push({ id, projectId: "project_other", slug: "exact-match", ...patch } as Evaluator);
}

const oneTrace = () => harness({ traces: [assigned("trace_a", "topic_billing", 1)] });

/** The evaluator the move's online evaluation runs, and every evaluator of the project. */
function moved(h: TopicMoveHarness) {
  return {
    evaluatorId: h.monitors[0]?.evaluatorId,
    ours: h.evaluators.filter((row) => row.projectId === PROJECT).map((row) => row.id),
  };
}

describe("TopicMoveService evaluator id", () => {
  describe("given another project's evaluator holds the first derived id", () => {
    /** @scenario "An older evaluator holding the move's derived id moves it to the next id" */
    it("creates the evaluator under the next derived id", async () => {
      const h = oneTrace();
      held(h, derived(0));

      const outcome = await h.move();

      expect(outcome.status).toBe("finalized");
      expect(moved(h)).toEqual({ evaluatorId: derived(1), ours: [derived(1)] });
      expect(h.evaluators.find((row) => row.id === derived(0))?.projectId).toBe("project_other");
    });
  });

  describe("given this project's evaluator under another slug holds the first derived id", () => {
    /** @scenario "An older evaluator holding the move's derived id moves it to the next id" */
    it("leaves it alone and creates the evaluator under the next derived id", async () => {
      const h = oneTrace();
      held(h, derived(0), { projectId: PROJECT, slug: "my-topics" });

      await h.move();

      expect(moved(h)).toEqual({ evaluatorId: derived(1), ours: [derived(0), derived(1)] });
    });
  });

  describe("when two passes walk the derived ids at once", () => {
    /** @scenario "Every pass walking the derived evaluator ids lands on the same id" */
    it("adopts the evaluator the other pass created on the same index", async () => {
      const h = oneTrace();
      held(h, derived(0));
      h.state.onEvaluatorCreate = () => {
        const other = { id: derived(1), projectId: PROJECT, slug: TOPIC_MOVE_EVALUATOR_SLUG };
        h.evaluators.push(other as Evaluator);
      };

      await h.move();

      expect(moved(h)).toEqual({ evaluatorId: derived(1), ours: [derived(1)] });
    });

    /** @scenario "Every pass walking the derived evaluator ids lands on the same id" */
    it("derives the same walk on every pass", async () => {
      const first = oneTrace();
      const second = oneTrace();
      held(first, derived(0));
      held(second, derived(0));

      await first.move();
      await second.move();

      expect(moved(second).evaluatorId).toBe(moved(first).evaluatorId);
    });
  });

  describe("given older evaluators hold every derived id up to the cap", () => {
    /** @scenario "A move whose derived evaluator ids are all taken finishes as evaluator_id_taken" */
    it("finishes as evaluator_id_taken without creating anything", async () => {
      const h = oneTrace();
      for (let index = 0; index < TOPIC_MOVE_EVALUATOR_ID_ATTEMPTS; index++)
        held(h, derived(index));

      const outcome = await h.move();

      expect(outcome).toMatchObject({
        status: "finalized",
        report: { skipped: "evaluator_id_taken" },
      });
      expect(moved(h)).toEqual({ evaluatorId: undefined, ours: [] });
      expect(h.store.defaultEvaluations.get(PROJECT)).toBeUndefined();
    });
  });

  describe("when the create fails for another reason", () => {
    /** @scenario "Every pass walking the derived evaluator ids lands on the same id" */
    it("fails the pass instead of walking on to the next id", async () => {
      const h = oneTrace();
      h.state.onEvaluatorCreate = () => {
        throw new Error("The database is not answering");
      };

      await expect(h.move()).rejects.toThrow("not answering");
      expect(moved(h).ours).toEqual([]);
    });
  });
});
