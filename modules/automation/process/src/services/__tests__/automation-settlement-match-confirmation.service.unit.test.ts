import type { TriggerSummary } from "@langwatch/automation-contract";
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import type {
  DerivedTraceEvent,
  TraceQueryEvaluationRun,
  TraceSummaryData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  failingResultsPlan,
  fixedQueryFlag,
  microbatchPlan,
  tracesRowsPlan,
} from "../../__tests__/testing.ts";
import {
  AutomationSettlementMatchConfirmationService,
  type AutomationSettlementEvaluationFilters,
  type AutomationSettlementTraceFilters,
} from "../../features/settlement/services/automation-settlement-match-confirmation.service.ts";
import { AutomationSettlementTraceRepository } from "../../repositories/automation-settlement-read.repository.ts";
import { triggerQueryDigest } from "../../rules/trigger-settlement.rules.ts";

function unavailable(): never {
  throw new Error("not used by this test");
}

class TestEvaluations {
  readonly lookups: { tenantId: string; traceId: string }[] = [];
  runs: EvaluationRunData[] = [];

  validateTemplateDraft(): never {
    return unavailable();
  }
  testFire(): never {
    return unavailable();
  }
  executeForTrace(): never {
    return unavailable();
  }
  upsertRun(): never {
    return unavailable();
  }
  upsertRuns(): never {
    return unavailable();
  }
  getRunByEvaluationId(): never {
    return unavailable();
  }
  findRunByEvaluationId(): never {
    return unavailable();
  }
  findRunsByTraceId(input: { tenantId: string; traceId: string }): Promise<EvaluationRunData[]> {
    this.lookups.push(input);
    return Promise.resolve(this.runs);
  }
  findInputs(): never {
    return unavailable();
  }
  getMonitorPerformance(): never {
    return unavailable();
  }
}

class TestTraces extends AutomationSettlementTraceRepository {
  // `TraceService` grew these and the fakes did not follow. A member left
  // off a double is a method the real service has that no test here would
  // notice going wrong.
  getFullRecord(): Promise<never> {
    return Promise.reject(new Error("not used by this test"));
  }

  getFullThread(): Promise<never> {
    return Promise.reject(new Error("not used by this test"));
  }

  classification = { evaluations: false, events: false, spans: false };
  readonly classifications: string[] = [];
  readonly eventRequests: {
    projectId: string;
    traceId: string;
    occurredAtMs?: number;
    foldVersion?: number;
  }[] = [];
  events: DerivedTraceEvent[] = [];

  getById(): never {
    return unavailable();
  }

  hideRestrictedContent(): never {
    return unavailable();
  }

  deriveEvents(input: {
    projectId: string;
    traceId: string;
    occurredAtMs?: number;
    foldVersion?: number;
  }): Promise<DerivedTraceEvent[]> {
    this.eventRequests.push(input);
    return Promise.resolve(this.events);
  }

  getEvaluationSpans(): never {
    return unavailable();
  }
  getEvaluationEvents(): never {
    return unavailable();
  }
  getSpanTreePage(): never {
    return unavailable();
  }
  getSpanTreeDelta(): never {
    return unavailable();
  }
  buildQueryFieldCatalogue(): never {
    return unavailable();
  }
  classifyQuery(input: { query: string }) {
    this.classifications.push(input.query);
    return this.classification;
  }
  resolveTraceSettleSettings(): never {
    return unavailable();
  }
  findSummary(): never {
    return unavailable();
  }
}

class TestFilterEvaluator
  implements AutomationSettlementTraceFilters, AutomationSettlementEvaluationFilters
{
  filterQueryResult = true;
  traceFilterResult = true;
  evaluationFilterResult = true;
  filterQueryCalls: {
    query: string;
    foldState: TraceSummaryData;
    evaluations: TraceQueryEvaluationRun[] | null;
    events: DerivedTraceEvent[] | null;
  }[] = [];
  traceFilterCalls: {
    filters: Record<string, unknown>;
    foldState: TraceSummaryData;
    events: DerivedTraceEvent[] | null;
  }[] = [];
  evaluationFilterCalls: {
    filters: Record<string, unknown>;
    evaluations: EvaluationRunData[];
  }[] = [];

  matchesFilterQuery(input: {
    query: string;
    foldState: TraceSummaryData;
    evaluations: TraceQueryEvaluationRun[] | null;
    events: DerivedTraceEvent[] | null;
  }): boolean {
    this.filterQueryCalls.push(input);
    return this.filterQueryResult;
  }

  matchesTraceFilters(input: {
    filters: Record<string, unknown>;
    foldState: TraceSummaryData;
    events: DerivedTraceEvent[] | null;
  }): boolean {
    this.traceFilterCalls.push(input);
    return this.traceFilterResult;
  }

  matchesEvaluationFilters(input: {
    filters: Record<string, unknown>;
    evaluations: EvaluationRunData[];
  }): boolean {
    this.evaluationFilterCalls.push(input);
    return this.evaluationFilterResult;
  }
}

function traceSummary(): TraceSummaryData {
  return {
    traceId: "trace-1",
    traceName: "trace",
    spanCount: 3,
    totalDurationMs: 10,
    computedIOSchemaVersion: "1",
    computedInput: "input",
    computedOutput: "output",
    timeToFirstTokenMs: null,
    timeToLastTokenMs: null,
    tokensPerSecond: null,
    containsErrorStatus: false,
    containsOKStatus: true,
    errorMessage: null,
    models: [],
    totalCost: null,
    nonBilledCost: null,
    tokensEstimated: false,
    totalPromptTokenCount: null,
    totalCompletionTokenCount: null,
    outputFromRootSpan: false,
    outputSpanEndTimeMs: 0,
    blockedByGuardrail: false,
    rootSpanType: null,
    containsAi: false,
    containsPrompt: false,
    selectedPromptId: null,
    selectedPromptSpanId: null,
    selectedPromptStartTimeMs: null,
    lastUsedPromptId: null,
    lastUsedPromptVersionNumber: null,
    lastUsedPromptVersionId: null,
    lastUsedPromptSpanId: null,
    lastUsedPromptStartTimeMs: null,
    topicId: null,
    subTopicId: null,
    annotationIds: [],
    attributes: {},
    occurredAt: 123,
    createdAt: 100,
    updatedAt: 123,
    LastEventOccurredAt: 123,
  };
}

function trigger(overrides: Partial<TriggerSummary> = {}): TriggerSummary {
  return {
    id: "trigger-1",
    projectId: "project-1",
    name: "Automation",
    action: "SEND_EMAIL",
    triggerKind: "AUTOMATION",
    actionParams: {},
    filters: {},
    filterQuery: null,
    alertType: null,
    message: null,
    customGraphId: null,
    notificationCadence: "immediate",
    traceDebounceMs: 0,
    templates: {
      slackTemplateType: null,
      slackTemplate: null,
      emailSubjectTemplate: null,
      emailBodyTemplate: null,
    },
    ...overrides,
  };
}

function createService(options: { queryFlagOn?: boolean } = {}) {
  const evaluations = new TestEvaluations();
  const traces = new TestTraces();
  const filterEvaluator = new TestFilterEvaluator();
  const spanReads: { tenantId: string; traceId: string; occurredAtMs?: number }[] = [];
  const service = AutomationSettlementMatchConfirmationService.create({
    evaluations,
    traces,
    traceFilters: filterEvaluator,
    evaluationFilters: filterEvaluator,
    spans: {
      getEvaluationMatchSpans: async (input) => {
        spanReads.push(input);
        return { spans: [], complete: true };
      },
    },
    queryFlag: fixedQueryFlag(options.queryFlagOn ?? false),
  });

  return { service, evaluations, traces, filterEvaluator, spanReads };
}

describe("AutomationSettlementMatchConfirmationService", () => {
  it("loads only the query dependencies before rejecting a settled notification match", async () => {
    const { service, evaluations, traces, filterEvaluator } = createService();
    traces.classification = { evaluations: true, events: true, spans: false };
    filterEvaluator.filterQueryResult = false;

    const confirmed = await service.confirms({
      trigger: trigger({ filterQuery: "evaluation:failed AND event:tool" }),
      projectId: "project-1",
      traceId: "trace-1",
      foldState: traceSummary(),
    });

    expect(confirmed).toBe(false);
    expect(traces.classifications).toEqual(["evaluation:failed AND event:tool"]);
    expect(evaluations.lookups).toEqual([{ tenantId: "project-1", traceId: "trace-1" }]);
    expect(traces.eventRequests).toEqual([
      { projectId: "project-1", traceId: "trace-1", occurredAtMs: 123, foldVersion: 3 },
    ]);
    expect(filterEvaluator.filterQueryCalls).toHaveLength(1);
  });

  it("does not consume evaluation reads or delivery eligibility when a legacy trace filter fails", async () => {
    const { service, evaluations, traces, filterEvaluator } = createService();
    filterEvaluator.traceFilterResult = false;

    const confirmed = await service.confirms({
      trigger: trigger({
        filters: {
          "events.event_type": ["tool"],
          "evaluations.passed": ["true"],
        },
      }),
      projectId: "project-1",
      traceId: "trace-1",
      foldState: traceSummary(),
    });

    expect(confirmed).toBe(false);
    expect(traces.eventRequests).toEqual([
      { projectId: "project-1", traceId: "trace-1", occurredAtMs: 123, foldVersion: 3 },
    ]);
    expect(evaluations.lookups).toEqual([]);
    expect(filterEvaluator.traceFilterCalls).toHaveLength(1);
    expect(filterEvaluator.evaluationFilterCalls).toEqual([]);
  });

  it("requires both legacy trace and evaluation filters before a persist match can dispatch", async () => {
    const { service, evaluations, filterEvaluator } = createService();
    filterEvaluator.evaluationFilterResult = false;

    const confirmed = await service.confirms({
      trigger: trigger({
        action: "ADD_TO_DATASET",
        filters: {
          "traces.origin": ["application"],
          "evaluations.passed": ["true"],
        },
      }),
      projectId: "project-1",
      traceId: "trace-1",
      foldState: traceSummary(),
    });

    expect(confirmed).toBe(false);
    expect(evaluations.lookups).toEqual([{ tenantId: "project-1", traceId: "trace-1" }]);
    expect(filterEvaluator.traceFilterCalls).toHaveLength(1);
    expect(filterEvaluator.evaluationFilterCalls).toHaveLength(1);
  });

  describe("given a trace whose only failed result is an audit", () => {
    const settled = { projectId: "project-1", traceId: "trace-1", foldState: traceSummary() };
    const run = (evaluationId: string, origin: EvaluationRunData["origin"]): EvaluationRunData => ({
      evaluationId,
      evaluatorId: "monitor-1",
      evaluatorType: "langevals/llm_boolean",
      evaluatorName: "Judge",
      traceId: "trace-1",
      isGuardrail: false,
      status: "processed",
      score: null,
      passed: origin !== "audit",
      label: null,
      details: null,
      inputs: null,
      error: null,
      errorDetails: null,
      createdAt: 1,
      updatedAt: 1,
      LastEventOccurredAt: 1,
      archivedAt: null,
      scheduledAt: 1,
      startedAt: 1,
      completedAt: 1,
      costId: null,
      origin,
    });
    const results = [run("eval-online", "online"), run("eval-audit", "audit")];
    const kept = [expect.objectContaining({ evaluationId: "eval-online" })];

    /** @scenario "An automation another event started is not confirmed by an audit result" */
    it("hands the legacy filters the ordinary result only", async () => {
      const { service, evaluations, filterEvaluator } = createService();
      evaluations.runs = results;

      await service.confirms({
        trigger: trigger({ filters: { "evaluations.passed": ["false"] } }),
        ...settled,
      });

      expect(filterEvaluator.evaluationFilterCalls.map((call) => call.evaluations)).toEqual([kept]);
    });

    /** @scenario "An automation another event started is not confirmed by an audit result" */
    it("hands a filter query and a statement's trace filter the ordinary result only", async () => {
      const { service, evaluations, traces, filterEvaluator } = createService({
        queryFlagOn: true,
      });
      evaluations.runs = results;
      traces.classification = { evaluations: true, events: false, spans: false };

      await service.confirms({
        trigger: trigger({ filterQuery: "evaluation:failed" }),
        ...settled,
      });
      await service.confirms({
        trigger: trigger({
          query: "SELECT TraceId FROM traces WHERE TotalCost > 0.5",
          matchPlan: tracesRowsPlan("evaluation:failed"),
        }),
        ...settled,
      });

      expect(filterEvaluator.filterQueryCalls.map((call) => call.evaluations)).toEqual([
        kept,
        kept,
      ]);
    });
  });

  describe("given a grandfathered condition-less automation", () => {
    /** @scenario "Automations that predate the rule keep firing" */
    it("still confirms its matches at dispatch time", async () => {
      // The write paths refuse this shape now. Rows saved before that rule keep
      // running unchanged: refusing them at dispatch would silently break
      // automations a customer is relying on, on a deploy they did not ask for.
      const { service, evaluations, traces, filterEvaluator } = createService();

      const confirmed = await service.confirms({
        trigger: trigger({ filters: {}, filterQuery: null }),
        projectId: "project-1",
        traceId: "trace-1",
        foldState: traceSummary(),
      });

      expect(confirmed).toBe(true);
      expect(evaluations.lookups).toEqual([]);
      expect(traces.eventRequests).toEqual([]);
      expect(filterEvaluator.traceFilterCalls).toEqual([]);
      expect(filterEvaluator.evaluationFilterCalls).toEqual([]);
    });
  });

  describe("given an email automation written before the filter-query migration", () => {
    const legacy = trigger({ filters: { "traces.origin": ["application"] } });
    const settled = { projectId: "project-1", traceId: "trace-1", foldState: traceSummary() };

    /** @scenario "A settled match is re-checked against an automation's legacy filters" */
    it("confirms a settled trace that carries the origin its filters name", async () => {
      const { service, filterEvaluator } = createService();

      const confirmed = await service.confirms({ trigger: legacy, ...settled });

      expect(confirmed).toBe(true);
      expect(filterEvaluator.traceFilterCalls).toEqual([
        {
          filters: { "traces.origin": ["application"] },
          foldState: settled.foldState,
          events: null,
        },
      ]);
      expect(filterEvaluator.filterQueryCalls).toEqual([]);
    });

    /** @scenario "A settled match whose legacy filters no longer hold is dropped quietly" */
    it("drops a settled trace that does not carry that origin without raising", async () => {
      const { service, filterEvaluator } = createService();
      filterEvaluator.traceFilterResult = false;

      await expect(service.confirms({ trigger: legacy, ...settled })).resolves.toBe(false);
    });
  });

  describe("given a trigger written as one statement over traces", () => {
    const settled = { projectId: "project-1", traceId: "trace-1", foldState: traceSummary() };

    describe("when the editor flag is on and a match of it settles", () => {
      /** @scenario "A trace statement's plan filter is confirmed at settlement" */
      it("checks the plan's trace filter and reads spans only when the filter names span fields", async () => {
        const plain = createService({ queryFlagOn: true });
        const traceOnly = trigger({
          query: "SELECT TraceId FROM traces WHERE TotalCost > 0.5",
          matchPlan: tracesRowsPlan("metadata.cost:>0.5"),
        });
        await expect(plain.service.confirms({ trigger: traceOnly, ...settled })).resolves.toBe(
          true,
        );
        expect(plain.filterEvaluator.filterQueryCalls.map((call) => call.query)).toEqual([
          "metadata.cost:>0.5",
        ]);
        expect(plain.spanReads).toEqual([]);

        const spanned = createService({ queryFlagOn: true });
        spanned.traces.classification = { evaluations: false, events: false, spans: true };
        spanned.filterEvaluator.filterQueryResult = false;
        const withSpans = trigger({
          query: "SELECT TraceId FROM traces WHERE has(Models, 'gpt-5')",
          matchPlan: tracesRowsPlan("spans.model:gpt-5"),
        });
        await expect(spanned.service.confirms({ trigger: withSpans, ...settled })).resolves.toBe(
          false,
        );
        expect(spanned.spanReads).toEqual([
          { tenantId: "project-1", traceId: "trace-1", occurredAtMs: 123 },
        ]);
        expect(spanned.evaluations.lookups).toEqual([]);
      });
    });

    describe("when the editor flag is off", () => {
      /** @scenario "With the flag off a trigger that has only a query matches nothing" */
      it("does not confirm a match of a trigger that has only a query", async () => {
        const { service, filterEvaluator } = createService({ queryFlagOn: false });
        const queryOnly = trigger({
          query: "SELECT TraceId FROM traces WHERE TotalCost > 0.5",
          matchPlan: tracesRowsPlan("metadata.cost:>0.5"),
        });

        await expect(service.confirms({ trigger: queryOnly, ...settled })).resolves.toBe(false);
        expect(filterEvaluator.filterQueryCalls).toEqual([]);
        expect(filterEvaluator.traceFilterCalls).toEqual([]);
      });

      /** @scenario "With the flag off a trigger that also has filterQuery keeps matching by it" */
      it("checks the filterQuery as before", async () => {
        const { service, filterEvaluator } = createService({ queryFlagOn: false });
        const both = trigger({
          query: "SELECT TraceId FROM traces WHERE TotalCost > 0.5",
          matchPlan: tracesRowsPlan("metadata.cost:>0.5"),
          filterQuery: "metadata.cost:>1",
        });

        await expect(service.confirms({ trigger: both, ...settled })).resolves.toBe(true);
        expect(filterEvaluator.filterQueryCalls.map((call) => call.query)).toEqual([
          "metadata.cost:>1",
        ]);
      });
    });
  });

  describe("given a trigger on the micro-batch path", () => {
    const settled = { projectId: "project-1", traceId: "trace-1", foldState: traceSummary() };
    const microbatch = trigger({
      query: "SELECT TraceId FROM traces WHERE positionCaseInsensitive(CapturedOutput, 'x') > 0",
      matchPlan: microbatchPlan(),
    });

    describe("when settlement confirms a match the micro-batch recorded", () => {
      /** @scenario "Settlement does not confirm a micro-batch match again in memory" */
      it("confirms it with no in-memory check and refuses one without the mark", async () => {
        const { service, filterEvaluator, evaluations, spanReads } = createService({
          queryFlagOn: true,
        });

        await expect(
          service.confirms({ trigger: microbatch, ...settled, confirmedBy: "microbatch" }),
        ).resolves.toBe(true);
        await expect(service.confirms({ trigger: microbatch, ...settled })).resolves.toBe(false);
        expect(filterEvaluator.filterQueryCalls).toEqual([]);
        expect(filterEvaluator.traceFilterCalls).toEqual([]);
        expect(evaluations.lookups).toEqual([]);
        expect(spanReads).toEqual([]);
      });
    });

    describe("when the query changed after the micro-batch matched the trace", () => {
      /** @scenario "A match checked against an earlier query is not confirmed by it" */
      it("refuses the mark of the earlier query and keeps the mark of the current one", async () => {
        const { service } = createService({ queryFlagOn: true });
        const marked = { trigger: microbatch, ...settled, confirmedBy: "microbatch" as const };

        await expect(
          service.confirms({ ...marked, checkedQuery: triggerQueryDigest("SELECT 1") }),
        ).resolves.toBe(false);
        await expect(
          service.confirms({ ...marked, checkedQuery: triggerQueryDigest(microbatch.query!) }),
        ).resolves.toBe(true);
      });
    });
  });

  describe("given a trigger on evaluation results whose query changed after a match", () => {
    const settled = { projectId: "project-1", traceId: "trace-1", foldState: traceSummary() };
    const current = trigger({
      query: "SELECT * FROM evaluations WHERE EvaluatorId = 'monitor_2' AND Passed = 0",
      matchPlan: failingResultsPlan("monitor_2"),
    });
    const earlier = triggerQueryDigest("SELECT * FROM evaluations WHERE EvaluatorId = 'monitor_1'");
    const run = (evaluatorId: string): EvaluationRunData => ({
      evaluationId: `eval-${evaluatorId}`,
      evaluatorId,
      evaluatorType: "langevals/llm_boolean",
      evaluatorName: null,
      traceId: "trace-1",
      isGuardrail: false,
      status: "processed",
      score: null,
      passed: false,
      label: null,
      details: null,
      inputs: null,
      error: null,
      errorDetails: null,
      createdAt: 1,
      updatedAt: 1,
      LastEventOccurredAt: 1,
      archivedAt: null,
      scheduledAt: null,
      startedAt: null,
      completedAt: 1,
      costId: null,
      origin: "online",
    });

    /** @scenario "A match checked against an earlier query is not confirmed by it" */
    it("confirms only when a stored result of the trace passes the current conditions", async () => {
      const { service, evaluations } = createService({ queryFlagOn: true });
      evaluations.runs = [run("monitor_1")];

      await expect(
        service.confirms({ trigger: current, ...settled, checkedQuery: earlier }),
      ).resolves.toBe(false);
      evaluations.runs = [run("monitor_1"), run("monitor_2")];
      await expect(
        service.confirms({ trigger: current, ...settled, checkedQuery: earlier }),
      ).resolves.toBe(true);
    });

    it("reads no results for a match checked against the current query", async () => {
      const { service, evaluations } = createService({ queryFlagOn: true });
      const checkedQuery = triggerQueryDigest(current.query!);

      await expect(service.confirms({ trigger: current, ...settled, checkedQuery })).resolves.toBe(
        true,
      );
      expect(evaluations.lookups).toEqual([]);
    });
  });
});
