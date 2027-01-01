/**
 * The move run again, held on its flags or a refusal, and over an evaluation a member deleted or
 * changed. Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import { EvaluatorNotFoundError } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import {
  assigned,
  harness,
  MOVE_MONITOR,
  moveObjectId,
  PROJECT,
  stoppedBeforeHistory,
} from "./topic-move.fixture.ts";

describe("TopicMoveService re-runs and holds", () => {
  describe("when the step runs again", () => {
    /** @scenario "Running the step twice creates nothing new" */
    it("creates nothing and sends nothing on a second run", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });

      await h.move();
      const second = await h.move();

      expect(second.status).toBe("finalized");
      expect(h.evaluators).toHaveLength(1);
      expect(h.monitors).toHaveLength(1);
      expect(h.reported).toHaveLength(1);
    });

    /** @scenario "An interrupted move reuses the evaluator it already created" */
    it("creates the online evaluation for the evaluator a refused pass created", async () => {
      const h = harness({ refuseMonitor: true });

      await h.move();
      h.state.refuseMonitor = false;
      const outcome = await h.move();

      expect(outcome.status).toBe("finalized");
      expect(h.evaluators).toHaveLength(1);
      expect(h.monitors).toHaveLength(1);
      expect(h.monitors[0]?.evaluatorId).toBe(h.evaluators[0]?.id);
    });
  });

  describe("given a member deleted the evaluation", () => {
    /** @scenario "An evaluation a member deleted stays deleted and is no default" */
    it("finishes the move without results or a default, before or after the move", async () => {
      const held = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });
      await held.move(stoppedBeforeHistory());
      held.deleteMonitor(MOVE_MONITOR);
      const moved = harness();
      await moved.move();
      moved.deleteMonitor(MOVE_MONITOR);

      const outcome = await held.move();

      expect(outcome).toMatchObject({
        status: "finalized",
        report: { skipped: "evaluation_deleted" },
      });
      expect(held.reported).toHaveLength(0);
      expect(held.monitors).toHaveLength(1);
      await expect(held.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toEqual(
        [],
      );
      await expect(moved.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toEqual(
        [],
      );
    });
  });

  describe("given a member changed the evaluation in place", () => {
    /** @scenario "An evaluation a member turned into another kind is no default and gets no history" */
    it("finishes without results or a default when its check type or evaluator changed", async () => {
      const before = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });
      await before.move(stoppedBeforeHistory());
      before.updateMonitor(MOVE_MONITOR, { checkType: "langevals/exact_match" });

      const outcome = await before.move();

      expect(outcome).toMatchObject({
        status: "finalized",
        report: { skipped: "evaluation_changed" },
      });
      expect(before.reported).toHaveLength(0);
      await expect(before.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toEqual(
        [],
      );
    });

    it("stops the backfill after the page where the evaluator changed", async () => {
      const h = harness({
        pageSize: 1,
        traces: [assigned("trace_a", "topic_billing", 1), assigned("trace_b", "topic_billing", 2)],
      });
      h.onReport(() => h.updateMonitor(MOVE_MONITOR, { evaluatorId: "evaluator_other" }));

      const outcome = await h.move();

      expect(outcome).toMatchObject({
        status: "finalized",
        report: { skipped: "evaluation_changed" },
      });
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_a"]);
      await expect(h.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toEqual([]);
    });
  });

  describe("given its flags", () => {
    /** @scenario "An organization with the flag off is held and moved once the flag is on" */
    it("holds the project while the flag is off and moves it once on", async () => {
      const h = harness({ flag: "off" });

      const held = await h.move();

      expect(held).toMatchObject({
        status: "migrated",
        heldReason: "person",
        report: { reason: "online_evaluations_editor_off" },
      });
      expect(h.evaluators).toHaveLength(0);
      expect(h.monitors).toHaveLength(0);

      h.state.flag = "on";
      const moved = await h.move();

      expect(moved.status).toBe("finalized");
      expect(h.monitors).toHaveLength(1);
    });

    /** @scenario "Without the NLP service a project keeps the daily clustering" */
    it("holds the project and creates nothing when no NLP service is configured", async () => {
      const h = harness({ nlpServiceUrl: null });

      await expect(h.move()).resolves.toMatchObject({
        status: "migrated",
        heldReason: "person",
        report: { reason: "nlp_service_not_configured" },
      });
      expect(h.evaluators).toHaveLength(0);
      expect(h.monitors).toHaveLength(0);
    });

    it("waits without a person when the flag cannot be read", async () => {
      const h = harness({ flag: "unreadable" });

      await expect(h.move()).resolves.toMatchObject({
        status: "migrated",
        heldReason: "pending",
        report: { reason: "flag_unreadable" },
      });
    });

    /** @scenario "Every project gets its evaluation before any history is sent" */
    it("creates and seeds in one pass, and writes the history in the next", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });

      const created = await h.pass();

      expect(created).toMatchObject({
        status: "migrated",
        heldReason: "pending",
        report: { reason: "history_waits", monitorId: MOVE_MONITOR, seeded: 2 },
      });
      expect(h.monitors).toHaveLength(1);
      expect(h.pageReads).toEqual([]);
      await expect(
        h.service.findActiveDefaultEvaluations({ projectId: PROJECT }),
      ).resolves.toHaveLength(1);

      const moved = await h.pass();

      expect(moved).toMatchObject({ status: "finalized", report: { sent: 1 } });
      expect(h.monitors).toHaveLength(1);
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_a"]);
    });

    /** @scenario "A project held before its history gets it on the next pass, once" */
    it("sends the history of a project held after seeding on its next pass, and never again", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });
      const held = await h.move(stoppedBeforeHistory());

      expect(held).toMatchObject({ status: "migrated", heldReason: "pending" });
      expect(h.reported).toHaveLength(0);

      const moved = await h.move();
      const again = await h.move();

      expect(moved.status).toBe("finalized");
      expect(again).toMatchObject({ status: "finalized", report: { alreadyMoved: true } });
      expect(h.monitors).toHaveLength(1);
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_a"]);
    });
  });

  describe("given saving the online evaluation is refused", () => {
    /** @scenario "A project whose evaluation cannot be saved is held with the reason" */
    it("holds the project with the refusal and marks no default", async () => {
      const h = harness({ refuseMonitor: true });

      const outcome = await h.move();

      expect(outcome).toMatchObject({
        status: "migrated",
        heldReason: "proof",
        report: {
          reason: "online_evaluation_not_saved",
          error: "The online evaluation was refused",
        },
      });
      await expect(h.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toEqual([]);
    });
  });

  describe("given a member archived the evaluator before its online evaluation was created", () => {
    /** @scenario "A move whose evaluator a member archived before its evaluation existed finishes" */
    it("finishes with no evaluation or default, and creates none on a re-run", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });
      h.state.onMonitorCreate = () => {
        throw new EvaluatorNotFoundError(moveObjectId("evaluator"));
      };

      const outcome = await h.move();
      const again = await h.move();

      expect(outcome).toMatchObject({
        status: "finalized",
        report: { skipped: "evaluator_archived" },
      });
      expect(again.status).toBe("finalized");
      expect(h.monitors).toHaveLength(0);
      expect(h.reported).toHaveLength(0);
      await expect(h.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toEqual([]);
    });
  });
});
