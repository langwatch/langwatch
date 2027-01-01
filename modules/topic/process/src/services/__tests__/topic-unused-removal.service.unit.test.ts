/**
 * Which projects the move gives an evaluation, and the clean-up of the ones it gave for nothing.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import type { EvaluatorVersion } from "@langwatch/evaluator-contract";
import { getEnvironment } from "@langwatch/ksuid";
import type { TraceTopicLabelledTrace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type { MemoryTopicProject } from "../../repositories/memory/topic-memory.store.ts";
import { topicMoveObjectId } from "../../rules/topic-move.rules.ts";
import {
  assigned,
  DAY,
  harness,
  MOVE_MONITOR,
  moveObjectId,
  NOW,
  PROJECT,
  type TopicMoveHarness,
} from "./topic-move.fixture.ts";

const row = (h: TopicMoveHarness) => h.store.defaultEvaluations.get(PROJECT);
const liveEvaluators = (h: TopicMoveHarness) =>
  h.evaluators.filter((evaluator) => !evaluator.archivedAt).map(({ id }) => id);

/** A project the move gave an evaluation although its topics were never in use. */
async function movedForNothing() {
  const traces: TraceTopicLabelledTrace[] = [assigned("trace_only_now", "topic_billing", 1)];
  const h = harness({ traces });
  await h.pass();
  traces.length = 0;
  const { status } = await h.pass();
  expect(status).toBe("finalized");
  expect(h.reported).toHaveLength(0);
  return { h, traces };
}

const clusteringCost = (recordedAtMs: number) => ({
  projectId: PROJECT,
  amount: 0.01,
  currency: "USD" as const,
  tracesCount: 20,
  topicsCount: 2,
  subtopicsCount: 0,
  isIncremental: false,
  recordedAtMs,
});

/** A project with one finished run of the daily clustering. */
const historyOf = (run: { tracesProcessed: number; atMs: number }): MemoryTopicProject => ({
  topics: [],
  clusteringStatus: null,
  clusteringRunHistory: [
    {
      runId: "run_1",
      trigger: "scheduled",
      startedAt: run.atMs,
      finishedAt: run.atMs,
      outcome: run.tracesProcessed > 0 ? "completed" : "failed",
      mode: "batch",
      skippedReason: null,
      errorCode: null,
      isErrorUserActionable: false,
      tracesProcessed: run.tracesProcessed,
      topicsCount: 0,
      subtopicsCount: 0,
      pages: 1,
    },
  ],
});

/** What a member can do to the evaluation, and the reason it is then kept for. */
const MEMBER_ACTS: [string, string, (h: TopicMoveHarness) => void][] = [
  ["edited it", "evaluation_edited", (h) => h.updateMonitor(MOVE_MONITOR, {}, "user_1")],
  ["paused it", "evaluation_edited", (h) => h.updateMonitor(MOVE_MONITOR, { enabled: false })],
  ["switched it on", "evaluation_edited", (h) => h.updateMonitor(MOVE_MONITOR, { enabled: true })],
  ["repurposed it", "evaluation_changed", (h) => h.updateMonitor(MOVE_MONITOR, { level: "trace" })],
  ["deleted it", "evaluation_gone", (h) => h.deleteMonitor(MOVE_MONITOR)],
  [
    "saved a version of its evaluator",
    "evaluator_edited",
    (h) => h.versions.versions.push({ authorKind: "user" } as EvaluatorVersion),
  ],
  [
    "labelled its evaluator",
    "evaluator_edited",
    (h) =>
      h.versions.labels.push({
        label: "production",
        versionId: "v1",
        version: 1,
        updatedAt: new Date(NOW),
        updatedById: null,
      }),
  ],
  [
    "runs its evaluator elsewhere",
    "evaluator_edited",
    (h) => h.addMonitor({ ...h.monitors[0]!, id: "monitor_member" }),
  ],
];

describe("TopicMoveService over projects whose topics are not in use", () => {
  /** @scenario "A project whose traces got no topic in the last 30 days gets no evaluation" */
  it.each([
    ["no trace has a topic", { traces: [] }],
    ["the newest is older than 30 days", { traces: [assigned("trace_old", "topic_billing", 31)] }],
    ["the editor flag is off", { traces: [], flag: "off" as const }],
    ["no NLP service is configured", { traces: [], nlpServiceUrl: null }],
  ])("creates nothing and settles when %s", async (_case, setup) => {
    const h = harness(setup);

    const outcome = await h.pass();

    expect(outcome).toEqual({ status: "migrated", report: { reason: "no_recent_topics" } });
    expect(h.evaluators).toEqual([]);
    expect(h.monitors).toEqual([]);
    expect(row(h)).toBeUndefined();
  });

  /** @scenario "A project that starts getting topics later is moved then" */
  it("moves the project once a trace gets a topic", async () => {
    const traces: TraceTopicLabelledTrace[] = [];
    const h = harness({ traces });
    await h.move();

    traces.push(assigned("trace_new", "topic_billing", 1));
    const outcome = await h.move();

    expect(outcome.status).toBe("finalized");
    expect(h.liveMonitorIds).toEqual([MOVE_MONITOR]);
    expect(h.reported.map(({ traceId }) => traceId)).toEqual(["trace_new"]);
  });

  /** @scenario "A project whose recent topics cannot be read waits" */
  it("waits for the next pass when the topics cannot be read", async () => {
    const h = harness();
    h.state.failTopicReads = true;

    const outcome = await h.pass();

    expect(outcome).toMatchObject({
      status: "migrated",
      heldReason: "pending",
      report: { reason: "recent_topics_unreadable" },
    });
    expect(h.monitors).toEqual([]);
  });

  /** @scenario "A move that already created its evaluation goes on without recent topics" */
  it("finishes on the evaluation an earlier pass created", async () => {
    const { h } = await movedForNothing();

    expect(row(h)).toMatchObject({ monitorCreated: true, monitorId: MOVE_MONITOR });
    expect(row(h)?.movedAtMs).not.toBeNull();
    expect(h.liveMonitorIds).toEqual([MOVE_MONITOR]);
  });
});

describe("TopicUnusedRemovalService", () => {
  describe("given an evaluation nothing used", () => {
    /** @scenario "A Topics evaluation the move created and nothing used is removed" */
    it("deletes the evaluation, archives its evaluator and leaves the project no default", async () => {
      const { h } = await movedForNothing();
      const topics = [...h.store.clusteringProject(PROJECT).seedTopics];

      const outcome = await h.cleanUp();

      expect(outcome).toEqual({
        status: "migrated",
        report: { reason: "unused_evaluation_removed" },
      });
      expect(h.liveMonitorIds).toEqual([]);
      expect(liveEvaluators(h)).toEqual([]);
      const scope = { projectId: PROJECT };
      await expect(h.service.findDefaultEvaluations(scope)).resolves.toEqual([]);
      await expect(h.service.findActiveDefaultEvaluations(scope)).resolves.toEqual([]);
      await expect(
        h.evaluationTopics.findForEvaluation({ ...scope, monitorId: MOVE_MONITOR }),
      ).resolves.toEqual([]);
      expect(h.store.clusteringProject(PROJECT).seedTopics).toEqual(topics);
      await expect(h.cleanUp()).resolves.toEqual(outcome);
      await expect(h.pass()).resolves.toMatchObject({ report: { reason: "no_recent_topics" } });
    });

    /** @scenario "A Topics evaluation a member created is never touched" */
    it("leaves a member's own Topics evaluation and evaluator", async () => {
      const { h } = await movedForNothing();
      const [ours] = h.monitors;
      h.addMonitor({ ...ours!, id: "monitor_member", evaluatorId: "evaluator_member" });
      h.evaluators.push({ ...h.evaluators[0]!, id: "evaluator_member", slug: "topics" });

      await h.cleanUp();

      expect(h.liveMonitorIds).toEqual(["monitor_member"]);
      expect(liveEvaluators(h)).toEqual(["evaluator_member"]);
    });

    /** @scenario "A clean-up that stopped halfway goes on where it stopped" */
    it.each(["the mark", "the delete", "the archive"])("goes on after %s", async (stop) => {
      const { h } = await movedForNothing();
      const saved = row(h)!;
      h.store.defaultEvaluations.set(PROJECT, {
        ...saved,
        monitorCreated: false,
        movedAtMs: null,
        backfillAfter: "removing",
      });
      if (stop !== "the mark") h.deleteMonitor(MOVE_MONITOR);
      if (stop === "the archive") h.evaluators[0]!.archivedAt = new Date(NOW);

      await expect(h.pass()).resolves.toMatchObject({ heldReason: "pending" });
      const outcome = await h.cleanUp();

      expect(outcome).toMatchObject({ report: { reason: "unused_evaluation_removed" } });
      expect(h.liveMonitorIds).toEqual([]);
      expect(liveEvaluators(h)).toEqual([]);
      await expect(h.cleanUp()).resolves.toEqual(outcome);
    });

    /** @scenario "A member's change after the clean-up stopped halfway is kept" */
    it.each([MEMBER_ACTS[0]!, MEMBER_ACTS[1]!, MEMBER_ACTS[3]!, MEMBER_ACTS[5]!])(
      "gives the row back when a member %s after a failed delete",
      async (_case, kept, act) => {
        const { h } = await movedForNothing();
        h.state.failMonitorDelete = true;
        await expect(h.cleanUp()).rejects.toThrow("not answering");
        expect(row(h)).toMatchObject({ backfillAfter: "removing", monitorCreated: false });
        h.state.failMonitorDelete = false;
        act(h);

        await expect(h.cleanUp()).resolves.toEqual({ status: "finalized", report: { kept } });

        expect(h.liveMonitorIds).toEqual([MOVE_MONITOR]);
        expect(liveEvaluators(h)).toEqual([moveObjectId("evaluator")]);
        expect(row(h)).toMatchObject({
          monitorId: MOVE_MONITOR,
          monitorCreated: true,
          movedAtMs: h.state.now,
          backfillAfter: null,
        });
      },
    );

    /** @scenario "A member's change after the clean-up stopped halfway is kept" */
    it("gives the row back when a member set an automation on it after a failed delete", async () => {
      const { h } = await movedForNothing();
      h.state.failMonitorDelete = true;
      await expect(h.cleanUp()).rejects.toThrow("not answering");
      h.state.failMonitorDelete = false;
      h.state.automations.push({ monitorId: MOVE_MONITOR, active: true });

      await expect(h.cleanUp()).resolves.toMatchObject({
        report: { kept: "automation_follows_it" },
      });

      expect(h.liveMonitorIds).toEqual([MOVE_MONITOR]);
      expect(row(h)).toMatchObject({ monitorCreated: true, backfillAfter: null });
    });

    /** @scenario "A member's change after the clean-up stopped halfway is kept" */
    it("leaves the evaluator a member changed after its evaluation was deleted", async () => {
      const { h } = await movedForNothing();
      h.state.failEvaluatorArchive = true;
      await expect(h.cleanUp()).rejects.toThrow("not answering");
      h.state.failEvaluatorArchive = false;
      h.versions.versions.push({ authorKind: "user" } as EvaluatorVersion);

      await expect(h.cleanUp()).resolves.toMatchObject({
        report: { reason: "unused_evaluation_removed" },
      });

      expect(h.liveMonitorIds).toEqual([]);
      expect(liveEvaluators(h)).toEqual([moveObjectId("evaluator")]);
    });

    /** @scenario "A move that stopped after it made the new evaluator goes on with that one" */
    it("adopts the evaluator it made when saving the project's row failed", async () => {
      const { h, traces } = await movedForNothing();
      await h.cleanUp();
      traces.push(assigned("trace_new", "topic_billing", 1));
      const removed = row(h)!;
      h.state.onEvaluatorCreate = () => {
        h.store.defaultEvaluations.set(PROJECT, { ...removed, version: removed.version + 1 });
      };
      await h.pass();
      expect(row(h)).toEqual({ ...removed, version: removed.version + 1 });
      expect(h.liveMonitorIds).toEqual([]);
      const [made] = liveEvaluators(h);

      await h.move();

      expect(liveEvaluators(h)).toEqual([made]);
      expect(row(h)).toMatchObject({ evaluatorId: made, monitorCreated: true });
      expect(h.liveMonitorIds).toHaveLength(1);
    });

    /** @scenario "A project whose evaluation was removed is moved again once its traces get topics" */
    it("moves the project again under new ids once a trace gets a topic", async () => {
      const { h, traces } = await movedForNothing();
      await h.cleanUp();
      traces.push(assigned("trace_new", "topic_billing", 1));

      await h.cleanUp();
      const outcome = await h.cleanUp();

      const second = topicMoveObjectId({
        resource: "monitor",
        projectId: PROJECT,
        index: 1,
        environment: getEnvironment(),
      });
      expect(outcome.status).toBe("finalized");
      expect(h.liveMonitorIds).toEqual([second]);
      expect(liveEvaluators(h)).toHaveLength(1);
      expect(liveEvaluators(h)).not.toContain(moveObjectId("evaluator"));
      expect(h.reported.map(({ traceId }) => traceId)).toEqual(["trace_new"]);
      expect(row(h)).toMatchObject({ monitorId: second, monitorCreated: true });
      await expect(h.cleanUp()).resolves.toMatchObject({ report: { kept: "topics_in_use" } });
    });
  });

  describe("given something speaks for keeping the evaluation", () => {
    const expectKept = async (h: TopicMoveHarness, reason: string) => {
      const before = { monitors: h.liveMonitorIds, evaluators: liveEvaluators(h), row: row(h) };
      await expect(h.cleanUp()).resolves.toEqual({ status: "finalized", report: { kept: reason } });
      expect({ monitors: h.liveMonitorIds, evaluators: liveEvaluators(h), row: row(h) }).toEqual(
        before,
      );
    };

    /** @scenario "A Topics evaluation with a result stays" */
    it("keeps one with a live result", async () => {
      const { h } = await movedForNothing();
      h.state.judged.add(MOVE_MONITOR);

      await expectKept(h, "has_results");
    });

    /** @scenario "A Topics evaluation with a result stays" */
    it("keeps one whose history was sent, once those traces are past 30 days", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });
      await h.move();
      h.state.now = NOW + 60 * DAY;

      await expectKept(h, "has_results");
    });

    /** @scenario "A Topics evaluation with a result stays" */
    it("keeps one whose row holds a sent position, without reading its results", async () => {
      const traces = [1, 2].map((age) => assigned(`trace_${age}`, "topic_billing", age));
      const h = harness({ traces, pageSize: 1 });
      await h.move();
      h.state.now = NOW + 60 * DAY;
      h.state.failResultReads = true;

      await expectKept(h, "has_results");
    });

    /** @scenario "A Topics evaluation something else follows stays" */
    it.each([true, false])("keeps one an automation follows, active: %s", async (active) => {
      const { h } = await movedForNothing();
      h.state.automations.push({ monitorId: MOVE_MONITOR, active });

      await expectKept(h, "automation_follows_it");
    });

    /** @scenario "A Topics evaluation something else follows stays" */
    it.each([
      ["its evaluator's id", moveObjectId("evaluator")],
      ["its name", "Topics"],
    ])("keeps one when an automation's query names %s", async (_case, named) => {
      const { h } = await movedForNothing();
      const query = `SELECT TraceId FROM evaluations WHERE x = '${named}'`;
      h.state.automations.push({ monitorId: null, query, active: true });

      await expectKept(h, "automation_follows_it");
    });

    /** @scenario "A Topics evaluation something else follows stays" */
    it.each([true, false])(
      "keeps one another evaluation runs after, enabled: %s",
      async (enabled) => {
        const { h } = await movedForNothing();
        h.addMonitor({
          ...h.monitors[0]!,
          id: "monitor_member",
          evaluatorId: "evaluator_member",
          enabled,
          query: `SELECT TraceId FROM evaluations WHERE EvaluatorId = '${MOVE_MONITOR}'`,
        });

        await expectKept(h, "evaluation_runs_after_it");
      },
    );

    /** @scenario "A Topics evaluation the move created and nothing used is removed" */
    it("removes one when an automation follows only another evaluation", async () => {
      const { h } = await movedForNothing();
      h.state.automations.push({ monitorId: "monitor_member", active: true });

      await h.cleanUp();

      expect(h.liveMonitorIds).toEqual([]);
    });

    /** @scenario "A Topics evaluation of a project whose traces still get topics stays" */
    it("keeps one of a project whose topics are in use", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });
      await h.move();

      await expectKept(h, "topics_in_use");
    });

    /** @scenario "A Topics evaluation of a project whose traces still get topics stays" */
    it("goes on with a move that had not finished", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1)] });
      await h.pass();

      await expect(h.cleanUp()).resolves.toMatchObject({ status: "finalized" });
      expect(h.reported).toHaveLength(1);
      expect(row(h)?.movedAtMs).not.toBeNull();
    });

    /** @scenario "A Topics evaluation a member touched stays" */
    it.each(MEMBER_ACTS)("keeps one when a member %s", async (_case, reason, act) => {
      const { h } = await movedForNothing();
      act(h);

      await expectKept(h, reason);
    });
  });

  describe("given the online evaluations editor is not on for the project", () => {
    const HOLDS = [
      ["off", "person", "online_evaluations_editor_off"],
      ["unreadable", "pending", "flag_unreadable"],
    ] as const;

    /** @scenario "The clean-up holds a project whose editor flag is off and goes on once it is on" */
    it.each(HOLDS)("removes nothing while the flag is %s", async (flag, heldReason, reason) => {
      const { h } = await movedForNothing();
      const before = row(h);
      h.state.flag = flag;

      await expect(h.cleanUp()).resolves.toMatchObject({
        status: "migrated",
        heldReason,
        report: { reason },
      });
      expect(h.liveMonitorIds).toEqual([MOVE_MONITOR]);
      expect(liveEvaluators(h)).toEqual([moveObjectId("evaluator")]);
      expect(row(h)).toEqual(before);

      h.state.flag = "on";
      await h.cleanUp();
      expect(h.liveMonitorIds).toEqual([]);
      expect(liveEvaluators(h)).toEqual([]);
    });

    /** @scenario "The clean-up holds a project whose editor flag is off and goes on once it is on" */
    it.each(HOLDS)(
      "goes no further after a stop while the flag is %s",
      async (flag, heldReason) => {
        const { h } = await movedForNothing();
        h.state.failMonitorDelete = true;
        await expect(h.cleanUp()).rejects.toThrow("not answering");
        h.state.failMonitorDelete = false;
        h.state.flag = flag;

        await expect(h.cleanUp()).resolves.toMatchObject({ heldReason });
        expect(h.liveMonitorIds).toEqual([MOVE_MONITOR]);

        h.state.flag = "on";
        await h.cleanUp();
        expect(h.liveMonitorIds).toEqual([]);
      },
    );
  });

  describe("given the system cannot tell unused from expired", () => {
    const expectKept = async (h: TopicMoveHarness, reason: string) => {
      await expect(h.cleanUp()).resolves.toEqual({ status: "finalized", report: { kept: reason } });
      expect(h.liveMonitorIds).toEqual([MOVE_MONITOR]);
      expect(liveEvaluators(h)).toEqual([moveObjectId("evaluator")]);
    };

    /** @scenario "A Topics evaluation of a project that went idle stays" */
    it.each([
      ["with no trace left", []],
      ["with only older traces", [31, 40]],
    ])("keeps one of a project without traces for 30 days, %s", async (_case, ages) => {
      const { h } = await movedForNothing();
      h.state.unlabelledAges = ages;

      await expectKept(h, "project_idle");
    });

    /** @scenario "A Topics evaluation whose project had topics when it was made stays" */
    it("keeps one whose topics stopped more than 30 days ago", async () => {
      const { h, traces } = await movedForNothing();
      traces.push(assigned("trace_then", "topic_billing", 5));
      h.state.now = NOW + 40 * DAY;
      h.state.retentionDays = 365;

      await expectKept(h, "topics_were_in_use");
    });

    /** @scenario "A Topics evaluation whose project's daily clustering ran in its history stays" */
    it.each(["a cost", "a run"])("keeps one when only %s of it is left", async (left) => {
      const { h } = await movedForNothing();
      const atMs = NOW - 3 * DAY;
      if (left === "a cost") h.store.costs.push(clusteringCost(atMs));
      else h.store.projects.set(PROJECT, historyOf({ tracesProcessed: 20, atMs }));

      await expectKept(h, "topics_were_in_use");
    });

    /** @scenario "A Topics evaluation the move created and nothing used is removed" */
    it.each([
      ["ran before its history", { tracesProcessed: 20, atMs: NOW - 40 * DAY }],
      ["never got to a trace", { tracesProcessed: 0, atMs: NOW - 3 * DAY }],
    ])("removes one when the daily clustering %s", async (_case, run) => {
      const { h } = await movedForNothing();
      h.store.projects.set(PROJECT, historyOf(run));

      await expect(h.cleanUp()).resolves.toMatchObject({
        report: { reason: "unused_evaluation_removed" },
      });
    });

    /** @scenario "A Topics evaluation whose traces or results may have been deleted stays" */
    it.each([
      ["retention is shorter than its history", { retentionDays: 30 }],
      ["no trace from before its history is left", { unlabelledAges: [1, 20] }],
      ["the evaluation is older than retention", { now: NOW + 20 * DAY, unlabelledAges: [1, 60] }],
    ])("keeps one when %s", async (_case, state) => {
      const { h } = await movedForNothing();
      Object.assign(h.state, state);

      await expectKept(h, "history_may_be_deleted");
    });

    /** @scenario "A Topics evaluation the move created and nothing used is removed" */
    it("removes one of a project that keeps its traces forever, however old it is", async () => {
      const { h } = await movedForNothing();
      Object.assign(h.state, { retentionDays: 0, now: NOW + 60 * DAY, unlabelledAges: [1, 100] });

      await expect(h.cleanUp()).resolves.toMatchObject({
        report: { reason: "unused_evaluation_removed" },
      });
      expect(h.liveMonitorIds).toEqual([]);
    });
  });

  /** @scenario "A Topics evaluation whose use cannot be read waits" */
  it.each([
    ["failTopicReads", "recent_topics_unreadable"],
    ["failRetentionReads", "earlier_topics_unreadable"],
    ["failResultReads", "results_unreadable"],
    ["failAutomationReads", "followers_unreadable"],
  ] as const)("waits while %s is set", async (failing, reason) => {
    const { h } = await movedForNothing();
    h.state[failing] = true;

    await expect(h.cleanUp()).resolves.toMatchObject({ heldReason: "pending", report: { reason } });
    expect(h.liveMonitorIds).toEqual([MOVE_MONITOR]);

    h.state[failing] = false;
    await h.cleanUp();
    expect(h.liveMonitorIds).toEqual([]);
  });
});
