/**
 * A query's route is decided before recall and keys it, so LangWatch's routed and unrouted judges
 * never recall each other's verdicts; a monitor's kept rows key on the judge that answered them.
 * Through the real query judging, rows and recall services over the in-process store.
 * @see modules/instant-eval/specs/instant-eval-results.feature
 */
import type { LangWatchQLJudgementCall } from "@langwatch/analytics-contract";
import {
  instantEvalJudgeModelOf,
  type InstantEvalMonitorJudgment,
} from "@langwatch/instant-eval-contract";
import {
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  INSTANT_EVAL_JUDGE_MODEL_ID,
  INSTANT_EVAL_PRICING,
  type InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type {
  InstantEvalClassifyRequest,
  InstantEvalJudgeChannel,
} from "../../channels/instant-eval-judging.channel.ts";
import type {
  EvalResultRecord,
  EvalResultsRecallQuery,
  EvalResultsRepository,
  RecalledEvalResult,
} from "../../repositories/eval-results.repository.ts";
import { MemoryEvalResultsRepository } from "../../repositories/memory/memory.eval-results.repository.ts";
import { evalResultsJudgeModelOf } from "../../rules/eval-results-key.rules.ts";
import { EvalResultsMonitorService } from "../eval-results-monitor.service.ts";
import { EvalResultsRecallService } from "../eval-results-recall.service.ts";
import { InstantEvalJudgeRowsService } from "../instant-eval-judge-rows.service.ts";
import { InstantEvalQueryJudgingService } from "../instant-eval-query-judging.service.ts";

const PROJECT_ID = "project-1";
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

/** Answers every question with one probability, and keeps what it was sent. */
class ScriptedJudge implements InstantEvalJudgeChannel {
  readonly limits = INSTANT_EVAL_CLASSIFIER_LIMITS;
  readonly pricing = INSTANT_EVAL_PRICING;
  readonly requests: InstantEvalClassifyRequest[] = [];

  async classify(request: InstantEvalClassifyRequest): Promise<InstantEvalJudgement> {
    this.requests.push(request);
    return {
      verdicts: request.questions.map((question) => ({
        questionId: question.id,
        probability: 0.8,
      })),
      inputTokens: 100,
      isTextTruncated: false,
    };
  }
}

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
 * One project on LangWatch's judge whose search router flag a test flips, judging queries through
 * the real services; recall's judge model is composed as the app composes it.
 */
function routedProject() {
  const events: string[] = [];
  const state = { isSearchRouted: false };
  const kept = new LoggedResults(events);
  const judge = new ScriptedJudge();
  const results = EvalResultsRecallService.create({
    results: kept,
    peers: {
      isReleased: async () => {
        events.push("kept-results flag read");
        return true;
      },
      judgeModelOf: async ({ route }) =>
        evalResultsJudgeModelOf(
          instantEvalJudgeModelOf({ resolution: { kind: "langwatch" }, route }),
        ),
      retentionDaysOf: async () => 30,
    },
    now: () => AT.epochMilliseconds,
  });
  const service = InstantEvalQueryJudgingService.create({
    rows: InstantEvalJudgeRowsService.create({ judge, results }),
    budget: { reserve: async () => undefined, release: async () => undefined },
    gatewayBudget: { assertWithinGatewayBudget: async () => undefined },
    spend: { recordSpend: async () => undefined },
    holdPricing: async () => INSTANT_EVAL_PRICING,
    queryTokenBudget: 4_000_000,
    searchRouting: {
      isRouted: async () => {
        events.push("search router flag read");
        return state.isSearchRouted;
      },
    },
    ownModels: { isOwnDecisionModel: async () => false },
    now: () => AT,
  });
  const ask = () =>
    service.judgeQuery({ projectId: PROJECT_ID, judgements: [ANNOYED_CALL], rows: TRACE_ROWS });

  return { state, events, kept, judge, ask };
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
        expect(routed.rows[0]?.annoyed).toBe(0.8);
        expect(project.kept.store.findAll().map((row) => row.JudgeModel)).toEqual([
          UNROUTED,
          ROUTED_SEARCH,
        ]);

        project.state.isSearchRouted = false;
        await project.ask();
        project.state.isSearchRouted = true;
        await project.ask();

        expect(project.judge.requests).toHaveLength(2);
        expect(project.kept.store.findAll()).toHaveLength(2);
      });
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
        monitor.findJudgments(
          judgment({ kind: "langwatch_routed", route: { job: "llm_judge" } }),
        ),
      ).resolves.toEqual([]);
    });
  });
});
