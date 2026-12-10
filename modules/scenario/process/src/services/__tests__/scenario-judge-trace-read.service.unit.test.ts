/**
 * @see specs/scenarios/judge-reads-own-run-trace.feature
 */
import { JUDGE_TRACE_MAX_SPANS } from "@langwatch/scenario-contract/judge-trace-child-messages";
import type { BaseSpan, Protections, Span } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  ScenarioJudgeTraceReadService,
  type ScenarioJudgeTraceReads,
} from "../scenario-judge-trace-read.service.ts";

const PROJECT = "project-1";
const RUN_TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const OTHER_TRACE = "0af7651916cd43dd8448eb211c80319c";

const SEEN = { canSee: true, restrictVisibleTo: "Admins" };

const ADMIN_VIEW: Protections = {
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: { input: SEEN, output: SEEN, system: SEEN, tools: SEEN },
};

function span({
  spanId,
  traceId,
  parentId,
  params,
}: {
  spanId: string;
  traceId: string;
  parentId?: string;
  params?: BaseSpan["params"];
}): Span {
  return {
    span_id: spanId,
    trace_id: traceId,
    parent_id: parentId ?? null,
    type: "span",
    timestamps: { started_at: 1, finished_at: 2 },
    params: params ?? null,
  };
}

/** The project's stored spans, read the way the trace module reads one trace: by id, in-project. */
class FakeTraceReads implements ScenarioJudgeTraceReads {
  readonly reads: { projectId: string; traceId: string; protections: unknown }[] = [];
  readonly protectionsAsked: string[] = [];
  readonly calls: string[] = [];
  /** Trace ids with a summary row but no stored spans yet. */
  readonly summaryOnly = new Set<string>();
  /** Trace ids whose stored spans have no summary row yet. */
  readonly summaryMissing = new Set<string>();
  adminView: Protections = ADMIN_VIEW;

  constructor(
    private readonly stored: { projectId: string; span: Span }[],
    /** Spans the store answers beside the asked trace's own, as a leaking read would. */
    private readonly leaked: Span[] = [],
    /** The store's per-trace limit, which truncates silently. */
    private readonly storeLimit = JUDGE_TRACE_MAX_SPANS,
  ) {}

  findExistingTraceIds: ScenarioJudgeTraceReads["findExistingTraceIds"] = async ({
    projectId,
    traceIds,
  }) =>
    traceIds.filter(
      (traceId) =>
        this.summaryOnly.has(traceId) ||
        (!this.summaryMissing.has(traceId) &&
          this.stored.some((row) => row.projectId === projectId && row.span.trace_id === traceId)),
    );

  resolveAdminProtections: ScenarioJudgeTraceReads["resolveAdminProtections"] = async ({
    projectId,
  }) => {
    this.protectionsAsked.push(projectId);
    return this.adminView;
  };

  readOrderedSpansForTrace: ScenarioJudgeTraceReads["readOrderedSpansForTrace"] = async (input) => {
    this.reads.push(input);
    this.calls.push("read");
    const own = this.stored
      .filter((row) => row.projectId === input.projectId && row.span.trace_id === input.traceId)
      .map((row) => row.span)
      .slice(0, this.storeLimit);
    return [...own, ...this.leaked];
  };

  findTracePresence: ScenarioJudgeTraceReads["findTracePresence"] = async ({
    projectId,
    traceId,
  }) => {
    this.calls.push("count");
    const own = this.stored.filter(
      (row) => row.projectId === projectId && row.span.trace_id === traceId,
    );
    if (own.length === 0) return [];
    const spanCount = new Set(own.map((row) => row.span.span_id)).size;
    return [{ traceId, projectId, firstSeenAt: 1, lastSeenAt: 2, spanCount }];
  };
}

/** `count` stored spans of the run's trace. */
function spansOfRunTrace(count: number): { projectId: string; span: Span }[] {
  return Array.from({ length: count }, (_, index) => ({
    projectId: PROJECT,
    span: span({ spanId: `s${index}`, traceId: RUN_TRACE }),
  }));
}

/** A run whose child pinned RUN_TRACE before any of its spans were stored. */
async function pinnedRun(traces: FakeTraceReads) {
  const run = ScenarioJudgeTraceReadService.create({ traces, projectId: PROJECT });
  await expect(run.pin(RUN_TRACE)).resolves.toEqual({ ok: true });
  return run;
}

describe("ScenarioJudgeTraceReadService", () => {
  describe("given a run that pinned its fresh trace id", () => {
    /** @scenario "The judge of an http run reads its own trace with restricted content visible" */
    it("answers the trace's spans in the run's project, read as Admins see them", async () => {
      const stored: { projectId: string; span: Span }[] = [];
      const traces = new FakeTraceReads(stored);
      const run = await pinnedRun(traces);
      stored.push({ projectId: PROJECT, span: span({ spanId: "a", traceId: RUN_TRACE }) });

      const answer = await run.read(RUN_TRACE);

      expect(answer).toEqual({ status: 200, spans: [span({ spanId: "a", traceId: RUN_TRACE })] });
      expect(traces.reads).toEqual([
        { projectId: PROJECT, traceId: RUN_TRACE, protections: ADMIN_VIEW },
      ]);
      expect(traces.protectionsAsked).toEqual([PROJECT]);
    });

    /** @scenario "The judge's read of another trace id is refused" */
    it("refuses a read of another trace id without reading anything", async () => {
      const traces = new FakeTraceReads([
        { projectId: PROJECT, span: span({ spanId: "x", traceId: OTHER_TRACE }) },
      ]);
      const run = await pinnedRun(traces);

      await expect(run.read(OTHER_TRACE)).resolves.toEqual({ status: 403 });
      expect(traces.reads).toEqual([]);
    });

    /** @scenario "A second pin to another trace id is refused" */
    it("refuses a second pin to another id and keeps answering the first", async () => {
      const traces = new FakeTraceReads([]);
      const run = await pinnedRun(traces);

      await expect(run.pin(OTHER_TRACE)).resolves.toMatchObject({ ok: false });
      await expect(run.read(RUN_TRACE)).resolves.toMatchObject({ status: 200 });
      await expect(run.read(OTHER_TRACE)).resolves.toEqual({ status: 403 });
    });

    /** @scenario "A span linking to another trace never pulls that trace into the judge's read" */
    it("reads only the run's trace id when a span names another trace", async () => {
      const stored: { projectId: string; span: Span }[] = [];
      const leakedFromOther = span({ spanId: "o2", traceId: OTHER_TRACE });
      const traces = new FakeTraceReads(stored, [leakedFromOther]);
      const run = await pinnedRun(traces);
      const linking = span({
        spanId: "a",
        traceId: RUN_TRACE,
        parentId: "o1",
        params: {
          "langwatch.thread.id": "conversation-1",
          links: [{ trace_id: OTHER_TRACE, span_id: "o1" }],
        },
      });
      stored.push(
        { projectId: PROJECT, span: linking },
        {
          projectId: PROJECT,
          span: span({
            spanId: "o1",
            traceId: OTHER_TRACE,
            params: { "langwatch.thread.id": "conversation-1" },
          }),
        },
      );

      const answer = await run.read(RUN_TRACE);

      expect(answer).toEqual({ status: 200, spans: [linking] });
      expect(traces.reads.map((read) => read.traceId)).toEqual([RUN_TRACE]);
    });

    /** @scenario "A trace too large for one reply is refused, never truncated" */
    it("refuses a read of a trace the store truncated", async () => {
      const stored: { projectId: string; span: Span }[] = [];
      const run = await pinnedRun(new FakeTraceReads(stored));
      stored.push(...spansOfRunTrace(JUDGE_TRACE_MAX_SPANS + 5));

      await expect(run.read(RUN_TRACE)).resolves.toEqual({ status: 413 });
    });

    /** @scenario "A read the store cut short of the trace is refused" */
    it("refuses a read the store cut below the reply cap", async () => {
      const stored: { projectId: string; span: Span }[] = [];
      const traces = new FakeTraceReads(stored, [], 3);
      const run = await pinnedRun(traces);
      // The pin's freshness check counts too; only the read's own calls matter here.
      traces.calls.length = 0;
      stored.push(...spansOfRunTrace(5));

      await expect(run.read(RUN_TRACE)).resolves.toEqual({ status: 413 });
      // Counted before the read, so a span arriving mid-read cannot make the read look short.
      expect(traces.calls).toEqual(["count", "read"]);
    });

    /** @scenario "A trace of exactly the reply cap is answered whole" */
    it("answers a complete trace of exactly the cap", async () => {
      const stored: { projectId: string; span: Span }[] = [];
      const run = await pinnedRun(new FakeTraceReads(stored));
      stored.push(...spansOfRunTrace(JUDGE_TRACE_MAX_SPANS));

      const answer = await run.read(RUN_TRACE);

      expect(answer.status).toBe(200);
      expect(answer.spans).toHaveLength(JUDGE_TRACE_MAX_SPANS);
    });
  });

  describe("given a project whose Admins may not see system or tool turns", () => {
    /** @scenario "Hidden system or tool turns hide the judge's whole conversation" */
    it("reads the trace with input and output hidden as well, labelled as grading labels them", async () => {
      const traces = new FakeTraceReads([]);
      traces.adminView = {
        ...ADMIN_VIEW,
        contentCategories: {
          input: SEEN,
          output: SEEN,
          system: { canSee: false, restrictVisibleTo: "no one" },
          tools: SEEN,
        },
      };
      const run = await pinnedRun(traces);

      await run.read(RUN_TRACE);

      expect(traces.reads[0]?.protections).toMatchObject({
        canSeeCapturedInput: false,
        canSeeCapturedOutput: false,
        capturedInputVisibleTo: "no one",
        capturedOutputVisibleTo: "no one",
        contentCategories: {
          input: { canSee: false, restrictVisibleTo: "no one" },
          output: { canSee: false, restrictVisibleTo: "no one" },
        },
      });
    });
  });

  describe("given a trace id the project already holds spans under", () => {
    /** @scenario "A trace id that already holds spans cannot be pinned" */
    it("refuses the pin and answers no read for the run", async () => {
      const traces = new FakeTraceReads([
        { projectId: PROJECT, span: span({ spanId: "x", traceId: OTHER_TRACE }) },
      ]);
      const run = ScenarioJudgeTraceReadService.create({ traces, projectId: PROJECT });

      await expect(run.pin(OTHER_TRACE)).resolves.toMatchObject({ ok: false });
      await expect(run.read(OTHER_TRACE)).resolves.toEqual({ status: 403 });
      await expect(run.pin(RUN_TRACE)).resolves.toMatchObject({ ok: false });
      expect(traces.reads).toEqual([]);
    });
  });

  describe("given a trace id known to only one of the summary and span stores", () => {
    /** @scenario "A pin is refused when either a summary or stored spans exist for the id" */
    it.each([
      {
        name: "only a summary row",
        traces: () => {
          const traces = new FakeTraceReads([]);
          traces.summaryOnly.add(RUN_TRACE);
          return traces;
        },
      },
      {
        name: "only stored spans",
        traces: () => {
          const traces = new FakeTraceReads(spansOfRunTrace(1));
          traces.summaryMissing.add(RUN_TRACE);
          return traces;
        },
      },
    ])("refuses the pin when $name exists", async ({ traces }) => {
      const run = ScenarioJudgeTraceReadService.create({ traces: traces(), projectId: PROJECT });

      await expect(run.pin(RUN_TRACE)).resolves.toMatchObject({ ok: false });
      await expect(run.read(RUN_TRACE)).resolves.toEqual({ status: 403 });
    });
  });

  describe("given two pins racing before the first is checked", () => {
    it("lets only the first claim the run", async () => {
      const run = ScenarioJudgeTraceReadService.create({
        traces: new FakeTraceReads([]),
        projectId: PROJECT,
      });

      const [first, second] = await Promise.all([run.pin(RUN_TRACE), run.pin(OTHER_TRACE)]);

      expect(first).toEqual({ ok: true });
      expect(second).toMatchObject({ ok: false });
    });
  });

  describe("when the existence check fails", () => {
    it("refuses the pin rather than trusting the id", async () => {
      const traces = new FakeTraceReads([]);
      traces.findExistingTraceIds = async () => {
        throw new Error("clickhouse down");
      };
      const run = ScenarioJudgeTraceReadService.create({ traces, projectId: PROJECT });

      await expect(run.pin(RUN_TRACE)).resolves.toMatchObject({ ok: false });
      await expect(run.read(RUN_TRACE)).resolves.toEqual({ status: 403 });
    });
  });
});
