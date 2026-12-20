/**
 * Two passes moving one project at once: both derive the same evaluator and online evaluation,
 * create each at most once, and adopt the row's saved window and position.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import type { Evaluator } from "@langwatch/evaluator-contract";
import type { MonitorCreateInput } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import type { TopicDefaultEvaluationRow } from "../../repositories/topic-default-evaluation.repository.ts";
import {
  backfillCheckpointOf,
  parseBackfillCheckpoint,
  TOPIC_MOVE_EVALUATOR_SLUG,
  topicMoveBackfillWindow,
} from "../../rules/topic-move.rules.ts";
import {
  assigned,
  DAY,
  harness,
  MOVE_MONITOR,
  moveObjectId,
  BEFORE,
  NOW,
  PROJECT,
  type TopicMoveHarness,
} from "./topic-move.fixture.ts";

const MOVE_EVALUATOR = moveObjectId("evaluator");

/** Another pass's write landing first: the saved row changes and its version moves on. */
function otherPassWrites(h: TopicMoveHarness, patch: Partial<TopicDefaultEvaluationRow>): void {
  const row = h.store.defaultEvaluations.get(PROJECT)!;
  h.store.defaultEvaluations.set(PROJECT, { ...row, ...patch, version: row.version + 1 });
}

/** The move's row before its online evaluation is marked created, as a stopped pass leaves it. */
function unmarkedRow(h: TopicMoveHarness): void {
  h.store.defaultEvaluations.set(PROJECT, {
    projectId: PROJECT,
    evaluatorId: MOVE_EVALUATOR,
    monitorId: MOVE_MONITOR,
    monitorCreated: false,
    backfillAfter: null,
    movedAtMs: null,
    version: 0,
  });
}

/** The move's online evaluation as another pass creates it. */
function moveMonitor(patch: Partial<MonitorCreateInput> = {}): MonitorCreateInput {
  return {
    id: MOVE_MONITOR,
    projectId: PROJECT,
    name: "Topics",
    checkType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
    evaluatorId: MOVE_EVALUATOR,
    preconditions: [],
    parameters: {},
    sample: 1,
    executionMode: "ON_MESSAGE",
    level: "batch",
    ...patch,
  };
}

const oneTrace = () => harness({ traces: [assigned("trace_a", "topic_billing", 1)] });

describe("TopicMoveService with two passes on one project", () => {
  describe("when both create the move's objects at once", () => {
    /** @scenario "Every pass targets the same evaluator and online evaluation, derived from the project" */
    it("ends with one evaluator under the system slug when both create it", async () => {
      const h = oneTrace();
      h.state.onEvaluatorCreate = () => {
        const other = { id: MOVE_EVALUATOR, projectId: PROJECT, slug: TOPIC_MOVE_EVALUATOR_SLUG };
        h.evaluators.push(other as Evaluator);
      };

      const outcome = await h.move();

      expect(outcome.status).toBe("finalized");
      expect(h.evaluators).toEqual([expect.objectContaining({ slug: TOPIC_MOVE_EVALUATOR_SLUG })]);
      expect(h.monitors).toMatchObject([{ id: MOVE_MONITOR, evaluatorId: MOVE_EVALUATOR }]);
    });

    /** @scenario "Every pass targets the same evaluator and online evaluation, derived from the project" */
    it("creates nothing when the other pass created and marked the evaluation first", async () => {
      const h = oneTrace();
      h.state.onPresenceRead = () => {
        h.addMonitor(moveMonitor());
        // The other pass's mark saves the backfill's window in the same write.
        const window = topicMoveBackfillWindow({ beforeMs: BEFORE });
        otherPassWrites(h, {
          monitorCreated: true,
          backfillAfter: backfillCheckpointOf({ window }),
        });
      };

      const outcome = await h.move();

      expect(outcome).toMatchObject({ status: "finalized", report: { monitorId: MOVE_MONITOR } });
      expect(h.monitors).toHaveLength(1);
      expect(h.reported.map((result) => result.evaluatorId)).toEqual([MOVE_MONITOR]);
    });

    /** @scenario "A member's delete sticks once the move marked the evaluation created" */
    it("leaves a deleted evaluation deleted when its read was older than the mark", async () => {
      const h = oneTrace();
      h.state.onPresenceRead = () => {
        h.addMonitor(moveMonitor());
        otherPassWrites(h, { monitorCreated: true, movedAtMs: 1 });
        h.deleteMonitor(MOVE_MONITOR);
      };

      const outcome = await h.move();

      expect(outcome).toMatchObject({ status: "migrated", report: { reason: "move_taken_over" } });
      expect(h.monitors).toHaveLength(1);
      expect(h.liveMonitorIds).toEqual([]);
      await expect(h.move()).resolves.toMatchObject({ report: { alreadyMoved: true } });
      expect(h.liveMonitorIds).toEqual([]);
    });
  });

  describe("given the row is not yet marked created", () => {
    /** @scenario "The online evaluation is created only while the move's row is not marked" */
    it("creates a missing evaluation under the derived id and marks it", async () => {
      const h = oneTrace();
      unmarkedRow(h);

      const outcome = await h.move();

      expect(outcome).toMatchObject({ status: "finalized", report: { monitorId: MOVE_MONITOR } });
      expect(h.liveMonitorIds).toEqual([MOVE_MONITOR]);
      expect(h.store.defaultEvaluations.get(PROJECT)).toMatchObject({ monitorCreated: true });
    });

    /** @scenario "The online evaluation is created only while the move's row is not marked" */
    it("marks an evaluation that exists without creating a second one", async () => {
      const h = oneTrace();
      unmarkedRow(h);
      h.addMonitor(moveMonitor());

      const outcome = await h.move();

      expect(outcome).toMatchObject({ status: "finalized", report: { monitorId: MOVE_MONITOR } });
      expect(h.monitors).toHaveLength(1);
    });

    /** @scenario "The online evaluation is created only while the move's row is not marked" */
    it("goes on with the evaluation another pass created under the same id at once", async () => {
      const h = oneTrace();
      unmarkedRow(h);
      h.state.onMonitorCreate = (input) => void h.addMonitor(input);

      const outcome = await h.move();

      expect(outcome).toMatchObject({ status: "finalized", report: { monitorId: MOVE_MONITOR } });
      expect(h.monitors).toHaveLength(1);
    });

    /** @scenario "An evaluation a member turned into another kind is no default and gets no history" */
    it("finishes as changed when a member changed the evaluation before it was marked", async () => {
      const h = harness({ backfillFlag: "off", traces: [assigned("trace_a", "topic_billing", 1)] });
      unmarkedRow(h);
      h.addMonitor(moveMonitor({ checkType: "langevals/exact_match" }));

      const outcome = await h.move();

      expect(outcome).toMatchObject({
        status: "finalized",
        report: { skipped: "evaluation_changed" },
      });
      expect(h.monitors).toHaveLength(1);
      await expect(h.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toEqual([]);
    });

    /** @scenario "An evaluation a member edited while its creator was paused is never deleted" */
    it("deletes nothing when its creator resumes after an adopt, a finish and an edit", async () => {
      const h = oneTrace();
      let adopted: Awaited<ReturnType<TopicMoveHarness["move"]>> | undefined;
      h.state.afterMonitorCreate = async () => {
        adopted = await h.move();
        h.updateMonitor(MOVE_MONITOR, { checkType: "custom/edited" });
      };

      const resumed = await h.move();

      expect(adopted).toMatchObject({ status: "finalized", report: { monitorId: MOVE_MONITOR } });
      expect(resumed).toMatchObject({ status: "migrated", report: { reason: "move_taken_over" } });
      expect(h.liveMonitorIds).toEqual([MOVE_MONITOR]);
      expect(h.monitors).toMatchObject([{ checkType: "custom/edited" }]);
      await expect(h.move()).resolves.toMatchObject({ report: { alreadyMoved: true } });
      expect(h.liveMonitorIds).toEqual([MOVE_MONITOR]);
    });
  });

  describe("given the other pass saves the backfill first", () => {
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
        const after: [number, string] = [BEFORE - DAY, "trace_a"];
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
});
