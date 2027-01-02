/**
 * A query's route is decided before recall and keys it, so LangWatch's routed and unrouted judges
 * never recall each other's verdicts; a monitor's kept rows key on the judge that answered them.
 * Through the real services over memory stores and channels; other modules' APIs are fixtures.
 * @see modules/instant-eval/specs/instant-eval-results.feature
 */
import type { LangWatchQLJudgementCall } from "@langwatch/analytics-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import {
  INSTANT_EVALS_SEARCH_ROUTER_FLAG,
  instantEvalJudgeModelOf,
  type InstantEvalMonitorJudgment,
} from "@langwatch/instant-eval-contract";
import {
  INSTANT_EVAL_JUDGE_MODEL_ID,
  INSTANT_EVAL_PRICING,
  type InstantEvalJudgeApi,
} from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { DeterministicInstantEvalJudgeChannel } from "../../channels/memory/memory.instant-eval-judging.channel.ts";
import type {
  EvalResultRecord,
  EvalResultsRecallQuery,
  EvalResultsRepository,
  RecalledEvalResult,
} from "../../repositories/eval-results.repository.ts";
import { MemoryEvalResultsRepository } from "../../repositories/memory/memory.eval-results.repository.ts";
import { MemoryInstantEvalBudgetReservationsRepository } from "../../repositories/memory/memory.instant-eval-budget-reservations.repository.ts";
import { evalResultsJudgeModelOf } from "../../rules/eval-results-key.rules.ts";
import { EvalResultsMonitorService } from "../eval-results-monitor.service.ts";
import { EvalResultsRecallService } from "../eval-results-recall.service.ts";
import { InstantEvalDecisionModelJudgeService } from "../instant-eval-decision-model-judge.service.ts";
import { InstantEvalFreeBudgetService } from "../instant-eval-free-budget.service.ts";
import { InstantEvalGatewayBudgetService } from "../instant-eval-gateway-budget.service.ts";
import { InstantEvalJudgeRowsService } from "../instant-eval-judge-rows.service.ts";
import { InstantEvalJudgedSpendService } from "../instant-eval-judged-spend.service.ts";
import { InstantEvalQueryJudgingService } from "../instant-eval-query-judging.service.ts";
import { InstantEvalSearchRoutingService } from "../instant-eval-search-routing.service.ts";

const PROJECT_ID = "project-1";
const ORGANIZATION_ID = "organization-1";
const AT = Temporal.Instant.from("2026-12-02T10:00:00Z");
const UNROUTED = INSTANT_EVAL_JUDGE_MODEL_ID;
const ROUTED_SEARCH = `${INSTANT_EVAL_JUDGE_MODEL_ID}/routed?job=search`;
const ROUTED_LLM_JUDGE = `${INSTANT_EVAL_JUDGE_MODEL_ID}/routed?job=llm_judge`;

const ANNOYED_CALL = {
  column: "annoyed",
  function: "eval",
  reads: "probability",
  kind: "boolean",
  instructions: "Is the customer annoyed?",
  judgedText: { function: "llm_readable_trace", keyKind: "trace" },
} as LangWatchQLJudgementCall;

const TRACE_ROWS = [
  { TraceId: "trace-1", OccurredAt: "2026-12-02 09:00:00.000", annoyed: "where is my order?" },
];

/** The in-process store, logging the judge model every recall read asks for. */
class LoggedResults implements Pick<EvalResultsRepository, "insert" | "findLatestJudged"> {
  readonly store = MemoryEvalResultsRepository.create();

  constructor(private readonly events: string[]) {}

  insert(records: readonly EvalResultRecord[]): Promise<void> {
    return this.store.insert(records);
  }

  findLatestJudged(query: EvalResultsRecallQuery): Promise<readonly RecalledEvalResult[]> {
    this.events.push(`recall read under ${query.judgeModel}`);
    return this.store.findLatestJudged(query);
  }
}

/**
 * One free project on LangWatch's judge whose search router flag a test flips, judging queries
 * through the real services over memory stores; other modules' APIs are fixtures, and recall's
 * judge model is composed as the app composes it.
 */
function routedProject() {
  const events: string[] = [];
  const state = { isSearchRouted: false };
  const kept = new LoggedResults(events);
  const flags = createApiFixture<FeatureFlagApi>(
    {
      isEnabled: async (flagKey) => {
        if (flagKey !== INSTANT_EVALS_SEARCH_ROUTER_FLAG) {
          throw new Error(`${flagKey} is not read by a query's judging`);
        }
        events.push("search router flag read");
        return state.isSearchRouted;
      },
    },
    "FeatureFlagApi",
  );
  const projects = createApiFixture<ProjectApi>(
    {
      findOrganizationId: async () => ORGANIZATION_ID,
    },
    "ProjectApi",
  );
  // No gateway budget set, so every hold fits.
  const gateway = createApiFixture<GatewayApi>(
    {
      checkBudget: async () => ({
        decision: "allow",
        warnings: [],
        blockReason: null,
        blockedBy: [],
        scopes: [],
      }),
    },
    "GatewayApi",
  );
  const reservations = MemoryInstantEvalBudgetReservationsRepository.create({ now: () => AT });
  const judges = createApiFixture<InstantEvalJudgeApi>(
    {
      // The judge's spend row releases the hold the record names, once it counts the spend.
      recordSpend: async ({ organizationId, holdId }) => {
        if (holdId) await reservations.release({ organizationId, reservationId: holdId });
      },
      queryHoldPricing: async () => INSTANT_EVAL_PRICING,
      // Nothing spent yet.
      getSpendTotal: async () => ({ spendNanoUsd: 0 }),
    },
    "InstantEvalJudgeApi",
  );
  const decisionModels = createApiFixture<ModelProviderApi>(
    { resolveDecisionModel: async () => ({ kind: "langwatch" }) },
    "ModelProviderApi",
  );
  const hosted = DeterministicInstantEvalJudgeChannel.create();
  const judge = InstantEvalDecisionModelJudgeService.create({
    hosted,
    own: judges,
    decisionModels,
  });
  const results = EvalResultsRecallService.create({
    results: kept,
    peers: {
      isReleased: async () => {
        events.push("kept-results flag read");
        return true;
      },
      judgeModelOf: async ({ projectId, route }) =>
        evalResultsJudgeModelOf(
          instantEvalJudgeModelOf({
            resolution: await decisionModels.resolveDecisionModel({ projectId }),
            route,
          }),
        ),
      retentionDaysOf: async () => 30,
    },
    now: () => AT.epochMilliseconds,
  });
  const service = InstantEvalQueryJudgingService.create({
    rows: InstantEvalJudgeRowsService.create({ judge, results }),
    budget: InstantEvalFreeBudgetService.create({
      peers: {
        findOrganizationId: ({ projectId }) => projects.findOrganizationId(projectId),
        getMonthlyMaximum: async () => ({ monthlyMaximumUsd: null }),
        isFreePlan: async () => true,
        getSpendTotal: (input) => judges.getSpendTotal(input),
        isOwnDecisionModel: (input) => judge.isOwnDecisionModel(input),
      },
      reservations,
      now: () => AT,
    }),
    gatewayBudget: InstantEvalGatewayBudgetService.create({
      peers: {
        findSpendAttribution: async () => ({ organizationId: ORGANIZATION_ID, teamId: "team-1" }),
        checkBudget: (input) => gateway.checkBudget(input),
      },
    }),
    spend: InstantEvalJudgedSpendService.create({
      peers: {
        findOrganizationId: ({ projectId }) => projects.findOrganizationId(projectId),
        judges,
        runs: { recordSpendBesideBilled: async () => undefined },
        pricing: INSTANT_EVAL_PRICING,
      },
    }),
    holdPricing: () => judges.queryHoldPricing(),
    queryTokenBudget: 4_000_000,
    searchRouting: InstantEvalSearchRoutingService.create({
      flags,
      projects,
      judges: { routedSearchCall: async () => ({ outcome: "unrouted" }) },
      ownModels: judge,
    }),
    ownModels: judge,
    now: () => AT,
  });
  const ask = () =>
    service.judgeQuery({ projectId: PROJECT_ID, judgements: [ANNOYED_CALL], rows: TRACE_ROWS });

  return { state, events, kept, judge: hosted, ask };
}

describe("a query on LangWatch's judge, with results kept", () => {
  describe("given a row a query kept with the search router off", () => {
    describe("when the router is turned on and the same question is asked of the same text", () => {
      /** @scenario "A query's routed and unrouted LangWatch judges never recall each other's verdicts" */
      it("judges again on the route, then recalls only each judge's own row", async () => {
        const project = routedProject();
        await project.ask();

        project.state.isSearchRouted = true;
        const routed = await project.ask();

        expect(project.judge.requests).toHaveLength(2);
        expect(project.judge.requests[0]).not.toHaveProperty("route");
        expect(project.judge.requests[1]?.route).toEqual({ job: "search" });
        expect(project.kept.store.findAll().map((row) => row.JudgeModel)).toEqual([
          UNROUTED,
          ROUTED_SEARCH,
        ]);
        const [, routedRow] = project.kept.store.findAll();
        expect(routedRow?.Probability).toEqual(expect.any(Number));
        expect(routed.rows[0]?.annoyed).toBe(routedRow?.Probability);

        project.state.isSearchRouted = false;
        await project.ask();
        project.state.isSearchRouted = true;
        await project.ask();

        expect(project.judge.requests).toHaveLength(2);
        expect(project.kept.store.findAll()).toHaveLength(2);
      });
    });
  });

  describe("given a routed query whose route the judge dropped", () => {
    /** @scenario "An answer whose route was dropped is delivered and never kept" */
    it("delivers the answer, keeps nothing, and asks again next time", async () => {
      const project = routedProject();
      project.state.isSearchRouted = true;
      const answer = project.judge.classify.bind(project.judge);
      const dropping = vi.spyOn(project.judge, "classify").mockImplementation(async (...asked) => ({
        ...(await answer(...asked)),
        isRouteDropped: true,
      }));

      const judged = await project.ask();
      expect(judged.rows[0]?.annoyed).toEqual(expect.any(Number));
      expect(project.kept.store.findAll()).toEqual([]);

      dropping.mockRestore();
      await project.ask();
      expect(project.judge.requests).toHaveLength(2);
      expect(project.kept.store.findAll().map((row) => row.JudgeModel)).toEqual([ROUTED_SEARCH]);
    });
  });

  describe("given a project whose judged queries are routed", () => {
    describe("when a query recalls its kept results", () => {
      /** @scenario "A query's route is decided before recall and keys it" */
      it("reads the router first, then recalls under the routed judge model", async () => {
        const project = routedProject();
        project.state.isSearchRouted = true;

        await project.ask();

        expect(project.events).toEqual([
          "search router flag read",
          "kept-results flag read",
          `recall read under ${ROUTED_SEARCH}`,
        ]);
      });
    });
  });
});

describe("a monitor's judgment kept in eval_results", () => {
  const judgment = (
    judgeModel: InstantEvalMonitorJudgment["judgeModel"],
  ): InstantEvalMonitorJudgment => ({
    projectId: PROJECT_ID,
    monitorId: "monitor-1",
    traceId: "trace-1",
    occurredAt: AT.epochMilliseconds,
    question: { id: "judge", kind: "boolean", instructions: "Is the reply polite?" },
    inputs: { input: "where is my order?", output: "it ships tomorrow" },
    judgeModel,
  });
  const answer = { verdicts: [{ questionId: "judge", probability: 0.9 }] };

  describe("given a verdict kept by LangWatch's judge on the llm_judge route", () => {
    it("is kept under the routed judge, and recalled only for that judge", async () => {
      const kept = MemoryEvalResultsRepository.create();
      const monitor = EvalResultsMonitorService.create({
        results: kept,
        peers: { isReleased: async () => true, retentionDaysOf: async () => 30 },
        now: () => AT.epochMilliseconds,
      });
      const routed = judgment({ kind: "langwatch_routed", route: { job: "llm_judge" } });

      await monitor.keep({ ...routed, judgement: answer });

      expect(kept.findAll().map((row) => row.JudgeModel)).toEqual([ROUTED_LLM_JUDGE]);
      await expect(monitor.findJudgments(routed)).resolves.toHaveLength(1);
      await expect(monitor.findJudgments(judgment({ kind: "langwatch" }))).resolves.toEqual([]);
    });
  });

  describe("given a verdict kept by LangWatch's unrouted judge", () => {
    it("is kept under the id it always had, and never recalled for the routed judge", async () => {
      const kept = MemoryEvalResultsRepository.create();
      const monitor = EvalResultsMonitorService.create({
        results: kept,
        peers: { isReleased: async () => true, retentionDaysOf: async () => 30 },
        now: () => AT.epochMilliseconds,
      });

      await monitor.keep({ ...judgment({ kind: "langwatch" }), judgement: answer });

      expect(kept.findAll().map((row) => row.JudgeModel)).toEqual([UNROUTED]);
      await expect(
        monitor.findJudgments(judgment({ kind: "langwatch_routed", route: { job: "llm_judge" } })),
      ).resolves.toEqual([]);
    });
  });
});
