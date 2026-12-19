/**
 * The move run again, held on its flags or a refusal, raced by another pass, and over an evaluation
 * a member deleted or changed, or one already on the evaluator.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import type { MonitorCreateInput } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import type { TopicDefaultEvaluationRow } from "../../repositories/topic-default-evaluation.repository.ts";
import { backfillCheckpointOf, parseBackfillCheckpoint } from "../../rules/topic-move.rules.ts";
import {
  assigned,
  DAY,
  harness,
  NOW,
  PROJECT,
  type TopicMoveHarness,
} from "./topic-move.fixture.ts";

/** Another pass's write landing first: the saved row changes and its version moves on. */
function otherPassWrites(h: TopicMoveHarness, patch: Partial<TopicDefaultEvaluationRow>): void {
  const row = h.store.defaultEvaluations.get(PROJECT)!;
  h.store.defaultEvaluations.set(PROJECT, { ...row, ...patch, version: row.version + 1 });
}

const MOVED_EVALUATOR = "evaluator_moved";

/** A move row with its evaluation id claimed (or, as before claims, not) and not created. */
function claimedRow(h: TopicMoveHarness, monitorId: string | null): void {
  h.store.defaultEvaluations.set(PROJECT, {
    projectId: PROJECT,
    evaluatorId: MOVED_EVALUATOR,
    monitorId,
    monitorCreated: false,
    backfillAfter: null,
    movedAtMs: null,
    version: 0,
  });
}

function linkedMonitor(input: {
  evaluatorId: string;
  level: "trace" | "batch";
  checkType?: string;
  name?: string;
}): MonitorCreateInput {
  return {
    projectId: PROJECT,
    name: input.name ?? "Topics",
    checkType: input.checkType ?? TOPIC_CLUSTERING_EVALUATOR_TYPE,
    evaluatorId: input.evaluatorId,
    preconditions: [],
    parameters: {},
    sample: 1,
    executionMode: "ON_MESSAGE",
    level: input.level,
  };
}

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

    /** @scenario "A re-run adopts only a batch-level topic clustering evaluation on the evaluator" */
    it("adopts a batch topic clustering evaluation and passes over any other", async () => {
      const evaluatorId = MOVED_EVALUATOR;
      const adopting = harness();
      claimedRow(adopting, null);
      adopting.addMonitor(linkedMonitor({ evaluatorId, level: "batch" }));
      const passing = harness();
      claimedRow(passing, null);
      passing.addMonitor(linkedMonitor({ evaluatorId, level: "trace" }));
      const renamed = harness();
      claimedRow(renamed, null);
      renamed.addMonitor(linkedMonitor({ evaluatorId, level: "batch", name: "Topics 2" }));

      await adopting.move();
      await passing.move();
      await renamed.move();

      expect(adopting.monitors).toHaveLength(1);
      await expect(
        adopting.service.findDefaultEvaluations({ projectId: PROJECT }),
      ).resolves.toMatchObject([{ monitorId: "monitor_1" }]);
      expect(passing.monitors).toHaveLength(2);
      await expect(
        passing.service.findDefaultEvaluations({ projectId: PROJECT }),
      ).resolves.toMatchObject([{ monitorId: "monitor_2" }]);
      expect(renamed.monitors).toHaveLength(1);
      await expect(
        renamed.service.findDefaultEvaluations({ projectId: PROJECT }),
      ).resolves.toMatchObject([{ monitorId: "monitor_1" }]);
    });
  });

  describe("given a member deleted the evaluation", () => {
    /** @scenario "An evaluation a member deleted stays deleted and is no default" */
    it("finishes the move without results or a default, before or after the move", async () => {
      const held = harness({
        backfillFlag: "off",
        traces: [assigned("trace_a", "topic_billing", 1)],
      });
      await held.move();
      held.deleteMonitor("monitor_1");
      held.state.backfillFlag = "on";
      const moved = harness();
      await moved.move();
      moved.deleteMonitor("monitor_1");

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
      const before = harness({
        backfillFlag: "off",
        traces: [assigned("trace_a", "topic_billing", 1)],
      });
      await before.move();
      before.updateMonitor("monitor_1", { checkType: "langevals/exact_match" });
      before.state.backfillFlag = "on";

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
      h.onReport(() => h.updateMonitor("monitor_1", { evaluatorId: "evaluator_other" }));

      const outcome = await h.move();

      expect(outcome).toMatchObject({
        status: "finalized",
        report: { skipped: "evaluation_changed" },
      });
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_a"]);
      await expect(h.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toEqual([]);
    });
  });

  describe("given another pass runs the same project at once", () => {
    /** @scenario "A pass that loses the race for the online evaluation creates nothing" */
    it("creates nothing and goes on with the evaluation the other pass claimed first", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });
      h.state.onMonitorIdMinted = () => {
        const evaluatorId = h.evaluators[0]!.id;
        const other = h.addMonitor(linkedMonitor({ evaluatorId, level: "batch" }));
        otherPassWrites(h, { monitorId: other.id, monitorCreated: true });
      };

      const outcome = await h.move();

      expect(outcome).toMatchObject({ status: "finalized", report: { monitorId: "monitor_2" } });
      expect(h.monitors).toHaveLength(1);
      expect(h.reported.map((result) => result.evaluatorId)).toEqual(["monitor_2"]);
      await expect(h.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toMatchObject(
        [{ monitorId: "monitor_2" }],
      );
    });

    /** @scenario "A pass that loses the race for the online evaluation creates nothing" */
    it("creates nothing and stops when the other pass finished the move", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });
      h.state.onMonitorIdMinted = () => {
        const evaluatorId = h.evaluators[0]!.id;
        const other = h.addMonitor(linkedMonitor({ evaluatorId, level: "batch" }));
        otherPassWrites(h, { monitorId: other.id, monitorCreated: true, movedAtMs: 1 });
      };

      const outcome = await h.move();

      expect(outcome).toMatchObject({
        status: "migrated",
        heldReason: "pending",
        report: { reason: "move_taken_over" },
      });
      expect(h.monitors).toHaveLength(1);
      expect(h.reported).toHaveLength(0);
    });

    /** @scenario "A pass stops sending history once another pass took the move over" */
    it("stops the backfill when its saved position is no longer accepted", async () => {
      const h = harness({
        pageSize: 1,
        traces: [assigned("trace_a", "topic_billing", 1), assigned("trace_b", "topic_billing", 2)],
      });
      h.onReport(() => otherPassWrites(h, { movedAtMs: 1 }));

      const outcome = await h.move();

      expect(outcome).toMatchObject({
        status: "migrated",
        heldReason: "pending",
        report: { reason: "move_taken_over", superseded: true },
      });
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_a"]);
    });

    /** @scenario "A claimed online evaluation is created once, under the claimed id" */
    it("creates a claimed evaluation that is missing under the claimed id", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });
      claimedRow(h, "monitor_claimed");

      const outcome = await h.move();

      expect(outcome).toMatchObject({
        status: "finalized",
        report: { monitorId: "monitor_claimed" },
      });
      expect(h.liveMonitorIds).toEqual(["monitor_claimed"]);
      expect(h.store.defaultEvaluations.get(PROJECT)).toMatchObject({ monitorCreated: true });
    });

    /** @scenario "A claimed online evaluation is created once, under the claimed id" */
    it("marks a claimed evaluation that exists as created without a second one", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });
      const existing = h.addMonitor(
        linkedMonitor({ evaluatorId: MOVED_EVALUATOR, level: "batch" }),
      );
      claimedRow(h, existing.id);

      const outcome = await h.move();

      expect(outcome).toMatchObject({ status: "finalized", report: { monitorId: existing.id } });
      expect(h.monitors).toHaveLength(1);
    });

    /** @scenario "A claimed online evaluation is created once, under the claimed id" */
    it("goes on with the evaluation another pass created under the same id at once", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });
      claimedRow(h, "monitor_claimed");
      h.state.onMonitorCreate = (input) => void h.addMonitor(input);

      const outcome = await h.move();

      expect(outcome).toMatchObject({
        status: "finalized",
        report: { monitorId: "monitor_claimed" },
      });
      expect(h.monitors).toHaveLength(1);
    });

    /** @scenario "An evaluation a member edited while its creator was paused is never deleted" */
    it("deletes nothing when its creator resumes after an adopt, a finish and an edit", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });
      let adopted: Awaited<ReturnType<TopicMoveHarness["move"]>> | undefined;
      h.state.afterMonitorCreate = async () => {
        adopted = await h.move();
        h.updateMonitor("monitor_1", { checkType: "custom/edited" });
      };

      const resumed = await h.move();

      expect(adopted).toMatchObject({ status: "finalized", report: { monitorId: "monitor_1" } });
      expect(resumed).toMatchObject({ status: "migrated", report: { reason: "move_taken_over" } });
      expect(h.liveMonitorIds).toEqual(["monitor_1"]);
      expect(h.monitors).toMatchObject([{ checkType: "custom/edited" }]);
      await expect(h.move()).resolves.toMatchObject({ report: { alreadyMoved: true } });
      expect(h.liveMonitorIds).toEqual(["monitor_1"]);
    });

    /** @scenario "A pass whose write was refused adopts the saved window and position" */
    it("adopts the window and position another pass saved and finishes the history in it", async () => {
      const traces = [
        assigned("trace_a", "topic_billing", 1),
        assigned("trace_b", "topic_billing", 2),
        assigned("trace_c", "topic_billing", 3),
      ];
      const h = harness({ pageSize: 1, traces });
      const otherWindow = { sinceMs: NOW - 31 * DAY, beforeMs: NOW + DAY };
      let first = true;
      h.onReport(() => {
        if (!first) return;
        first = false;
        const after: [number, string] = [NOW - DAY, "trace_a"];
        otherPassWrites(h, { backfillAfter: backfillCheckpointOf({ window: otherWindow, after }) });
      });

      const outcome = await h.move();

      expect(outcome.status).toBe("finalized");
      expect(h.pageReads.at(-1)).toMatchObject({
        occurredSinceMs: otherWindow.sinceMs,
        occurredBeforeMs: otherWindow.beforeMs,
      });
      expect(new Set(h.reported.map((result) => result.traceId))).toEqual(
        new Set(["trace_a", "trace_b", "trace_c"]),
      );
      const saved = h.store.defaultEvaluations.get(PROJECT)!;
      expect(saved.movedAtMs).not.toBeNull();
      expect(parseBackfillCheckpoint(saved.backfillAfter).window).toEqual(otherWindow);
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

    it("waits without a person when the flag cannot be read", async () => {
      const h = harness({ flag: "unreadable" });

      await expect(h.move()).resolves.toMatchObject({
        status: "migrated",
        heldReason: "pending",
        report: { reason: "flag_unreadable" },
      });
    });

    /** @scenario "Backfill results wait for their own flag, after the evaluation and its topics" */
    it("creates and seeds the evaluation but writes no backfill result until the flag is on", async () => {
      const h = harness({
        backfillFlag: "off",
        traces: [assigned("trace_a", "topic_billing", 1)],
      });

      const held = await h.move();

      expect(held).toMatchObject({
        status: "migrated",
        heldReason: "person",
        report: { reason: "backfill_off", monitorId: "monitor_1", seeded: 2 },
      });
      expect(h.monitors).toHaveLength(1);
      expect(h.reported).toHaveLength(0);
      await expect(h.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toHaveLength(
        1,
      );

      h.state.backfillFlag = "on";
      const moved = await h.move();

      expect(moved.status).toBe("finalized");
      expect(h.monitors).toHaveLength(1);
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_a"]);
    });

    it("waits without a person when the backfill flag cannot be read", async () => {
      const h = harness({ backfillFlag: "unreadable" });

      await expect(h.move()).resolves.toMatchObject({
        status: "migrated",
        heldReason: "pending",
        report: { reason: "flag_unreadable", flag: "release_topic_move_backfill" },
      });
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
});
