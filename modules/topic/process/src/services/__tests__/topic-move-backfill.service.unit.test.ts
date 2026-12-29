/**
 * The move's history: the last 30 days of topic-labelled traces as backfill results, resumed
 * after a cut-short pass over the window it started with.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TOPIC_MOVE_HISTORY_MS_PER_PASS } from "../../rules/topic-move.rules.ts";
import { TopicMoveBackfillService } from "../topic-move-backfill.service.ts";
import { TopicMovePaceService } from "../topic-move-pace.service.ts";
import {
  abortAfterReports,
  assigned,
  DAY,
  harness,
  MOVE_MONITOR,
  BEFORE,
  NOW,
  PROJECT,
  stoppedBeforeHistory,
} from "./topic-move.fixture.ts";

describe("TopicMoveBackfillService", () => {
  describe("given a row with no saved backfill window", () => {
    /** @scenario "A row without a saved backfill window sends no history" */
    it("reads and sends nothing and reports the move as another pass's", async () => {
      const service = TopicMoveBackfillService.create({
        traces: createApiFixture<TraceApi>({}),
        evaluations: createApiFixture<EvaluationApi>({}),
        pace: TopicMovePaceService.create({ claims: { claim: async () => true } }),
      });
      const saved: unknown[] = [];

      const report = await service.run({
        projectId: PROJECT,
        monitorId: MOVE_MONITOR,
        evaluatorName: "Topics",
        topics: [],
        resumeFrom: {},
        onPage: async (position) => {
          saved.push(position);
          return { kind: "saved" };
        },
        isLive: async () => true,
      });

      expect(report).toEqual({
        sent: 0,
        skipped: 0,
        aborted: false,
        evaluationGone: false,
        superseded: true,
      });
      expect(saved).toEqual([]);
    });
  });

  describe("given traces assigned to topics in the last 30 days", () => {
    /** @scenario "Traces of the last 30 days with a topic become backfill results labelled by the topic" */
    it("writes one backfill result per assigned trace, labelled and dated", async () => {
      const traces = [
        assigned("trace_a", "topic_billing", 1),
        assigned("trace_b", "topic_shipping", 2, "conv_1"),
        assigned("trace_c", "topic_billing", 29),
      ];
      const h = harness({ traces });

      await h.move();

      expect(h.reported).toHaveLength(3);
      for (const result of h.reported) {
        expect(result.origin).toBe("backfill");
        expect(result.evaluatorId).toBe(MOVE_MONITOR);
        expect(result.evaluatorType).toBe(TOPIC_CLUSTERING_EVALUATOR_TYPE);
      }
      const byTrace = new Map(h.reported.map((result) => [result.traceId, result]));
      expect(byTrace.get("trace_a")).toMatchObject({ label: "Billing", occurredAt: BEFORE - DAY });
      expect(byTrace.get("trace_b")).toMatchObject({
        label: "Shipping",
        conversationId: "conv_1",
        occurredAt: BEFORE - 2 * DAY,
      });
      expect(byTrace.get("trace_c")?.label).toBe("Billing");
    });

    /** @scenario "A trace assigned to a subtopic is labelled with its top-level topic" */
    it("labels a trace by the top-level topic when its id names a subtopic", async () => {
      const h = harness({ traces: [assigned("trace_a", "sub_refunds", 1)] });

      await h.move();

      expect(h.reported[0]?.label).toBe("Billing");
    });

    /** @scenario "A trace whose topic no longer exists gets no backfill result" */
    it("sends nothing for a trace whose topic is gone", async () => {
      const h = harness({
        traces: [assigned("trace_a", "topic_gone", 1), assigned("trace_b", "topic_billing", 1)],
      });

      const outcome = await h.move();

      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_b"]);
      expect(outcome.report).toMatchObject({ sent: 1, skipped: 1 });
    });
  });

  describe("when a pass stops before the last page", () => {
    /** @scenario "An interrupted backfill resumes after its last page" */
    it("resumes the backfill after the last saved page and reuses the evaluation", async () => {
      const traces = [
        assigned("trace_a", "topic_billing", 1),
        assigned("trace_b", "topic_billing", 2),
        assigned("trace_c", "topic_billing", 3),
        assigned("trace_d", "topic_billing", 4),
      ];
      const h = harness({ traces, pageSize: 2 });

      const first = await h.move(abortAfterReports(h, 2));
      expect(first).toMatchObject({ status: "migrated", heldReason: "pending" });
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_a", "trace_b"]);

      const second = await h.move();

      expect(second.status).toBe("finalized");
      expect(h.reported.map((result) => result.traceId)).toEqual([
        "trace_a",
        "trace_b",
        "trace_c",
        "trace_d",
      ]);
      expect(h.pageReads.at(-2)?.after).toEqual([BEFORE - 2 * DAY, "trace_b"]);
      expect(h.monitors).toHaveLength(1);
    });

    /** @scenario "A resumed backfill reads the window it started with" */
    it("still sends a trace near the first pass's lower bound a day later", async () => {
      const traces = [
        assigned("trace_new", "topic_billing", 1),
        assigned("trace_old", "topic_billing", 29.5),
      ];
      const h = harness({ traces, pageSize: 1 });

      await h.move(abortAfterReports(h, 1));
      h.state.now = NOW + DAY;
      const second = await h.move();

      expect(second.status).toBe("finalized");
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_new", "trace_old"]);
      expect(h.pageReads.at(-1)).toMatchObject({
        occurredSinceMs: BEFORE - 30 * DAY,
        occurredBeforeMs: BEFORE,
      });
    });

    /** @scenario "A resumed backfill reads the window it started with" */
    it("keeps the first pass's window when its first page failed to send", async () => {
      const traces = [
        assigned("trace_new", "topic_billing", 1),
        assigned("trace_old", "topic_billing", 29.5),
      ];
      const h = harness({ traces });
      h.state.failReports = true;

      await expect(h.move()).rejects.toThrow("The report was refused");
      h.state.failReports = false;
      h.state.now = NOW + DAY;
      const second = await h.move();

      expect(second.status).toBe("finalized");
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_new", "trace_old"]);
      expect(h.pageReads.at(-1)).toMatchObject({
        occurredSinceMs: BEFORE - 30 * DAY,
        occurredBeforeMs: BEFORE,
      });
    });
  });

  describe("when a pass used up its sending time", () => {
    /** @scenario "A pass stops sending history after five minutes and the next pass goes on" */
    it("keeps the position, does no more work in that pass and goes on in the next", async () => {
      const traces = ["trace_a", "trace_b", "trace_c", "trace_d"].map((id, index) =>
        assigned(id, "topic_billing", index + 1),
      );
      const h = harness({ traces, pageSize: 2 });
      h.onReport(() => {
        if (h.reported.length === 2) h.state.passClockMs = TOPIC_MOVE_HISTORY_MS_PER_PASS;
      });

      await h.startPass();
      const cut = await h.move();
      const reads = h.pageReads.length;
      const again = await h.pass();

      expect(cut).toMatchObject({ status: "migrated", heldReason: "pending" });
      expect(again).toEqual({
        status: "migrated",
        heldReason: "pending",
        report: { reason: "history_pass_time_used" },
      });
      expect(h.pageReads).toHaveLength(reads);
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_a", "trace_b"]);

      await h.startPass();
      const next = await h.move();

      expect(next.status).toBe("finalized");
      expect(h.reported.map((result) => result.traceId)).toEqual([
        "trace_a",
        "trace_b",
        "trace_c",
        "trace_d",
      ]);
    });

    /** @scenario "A pass stops sending history after five minutes and the next pass goes on" */
    it("still creates the evaluation of a project it had not reached", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });
      await h.startPass();
      h.state.passClockMs = TOPIC_MOVE_HISTORY_MS_PER_PASS;

      const late = await h.pass();

      expect(late).toMatchObject({ status: "migrated", heldReason: "pending" });
      expect(h.monitors).toHaveLength(1);
      expect(h.reported).toEqual([]);

      await h.startPass();
      const next = await h.move();

      expect(next.status).toBe("finalized");
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_a"]);
    });
  });

  describe("when a member deletes the evaluation during the backfill", () => {
    /** @scenario "An evaluation deleted during the backfill stops it" */
    it("sends no further page and finishes the move with no default", async () => {
      const traces = [
        assigned("trace_a", "topic_billing", 1),
        assigned("trace_b", "topic_billing", 2),
        assigned("trace_c", "topic_billing", 3),
      ];
      const h = harness({ traces, pageSize: 1 });
      h.onReport(() => h.deleteMonitor(MOVE_MONITOR));

      const outcome = await h.move();

      expect(outcome).toMatchObject({
        status: "finalized",
        report: { skipped: "evaluation_deleted" },
      });
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_a"]);
      await expect(h.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toEqual([]);
    });
  });

  describe("given the backfill is held while the evaluation's live windows run", () => {
    /** @scenario "A held backfill that runs after live windows gives each trace exactly one result" */
    it("writes history only before the first live window, whenever it runs", async () => {
      const traces = [
        assigned("trace_history", "topic_billing", 1),
        assigned("trace_first_window", "topic_billing", 0),
        assigned("trace_later_window", "topic_billing", -1.5),
      ];
      const h = harness({ traces });

      await h.move(stoppedBeforeHistory());
      h.state.now = NOW + 3 * DAY;
      const moved = await h.move();

      expect(moved.status).toBe("finalized");
      expect(h.reported.map((result) => result.traceId)).toEqual(["trace_history"]);
      expect(h.pageReads.at(-1)).toMatchObject({ occurredBeforeMs: BEFORE });
    });
  });
});
