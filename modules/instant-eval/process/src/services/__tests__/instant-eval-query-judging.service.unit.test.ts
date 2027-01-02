/**
 * A synchronous query's judging: held, judged, recorded once (Alex, 2026-10-06, "Judge cycle").
 * Ported from main's instantEvalQueries and evaluateCancellation suites.
 * @see specs/lwql/eval-functions.feature
 * @see modules/instant-eval/specs/instant-eval-billing.feature
 */
import type { LangWatchQLJudgementCall } from "@langwatch/analytics-contract";
import { InstantEvalGatewayBudgetExceededError } from "@langwatch/instant-eval-contract";
import {
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  type InstantEvalJudgement,
  type InstantEvalJudgeSpendRecord,
  type InstantEvalPricing,
  type InstantEvalVerdict,
  INSTANT_EVAL_PRICING,
  InstantEvalJudgeStoppedError,
  instantEvalCostUsd,
  instantEvalPriceUsd,
} from "@langwatch/instant-eval-judge-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type {
  InstantEvalClassifyRequest,
  InstantEvalJudgeChannel,
} from "../../channels/instant-eval-judging.channel.ts";
import { MemoryEvalResultsRepository } from "../../repositories/memory/memory.eval-results.repository.ts";
import { MemoryInstantEvalBudgetReservationsRepository } from "../../repositories/memory/memory.instant-eval-budget-reservations.repository.ts";
import { EvalResultsRecallService } from "../eval-results-recall.service.ts";
import { InstantEvalFreeBudgetService } from "../instant-eval-free-budget.service.ts";
import { InstantEvalJudgeRowsService } from "../instant-eval-judge-rows.service.ts";
import {
  type InstantEvalJudgedSpend,
  InstantEvalJudgedSpendService,
} from "../instant-eval-judged-spend.service.ts";
import { InstantEvalQueryJudgingService } from "../instant-eval-query-judging.service.ts";
import type { InstantEvalSearchRoutingService } from "../instant-eval-search-routing.service.ts";

const AT = Temporal.Instant.from("2026-10-06T10:00:00Z");
const NANO = 1_000_000_000;
const TOKENS_PER_TEXT = 100;

type Answer = (input: {
  request: InstantEvalClassifyRequest;
  index: number;
  signal?: AbortSignal;
}) => Promise<InstantEvalJudgement>;

/** Answers every question of a request with one verdict, or as a test scripts it. */
class ScriptedJudge implements InstantEvalJudgeChannel {
  readonly limits = INSTANT_EVAL_CLASSIFIER_LIMITS;
  readonly pricing = INSTANT_EVAL_PRICING;
  readonly requests: InstantEvalClassifyRequest[] = [];
  readonly signals: (AbortSignal | undefined)[] = [];

  constructor(private readonly answer: Answer = answerEvery({ probability: 0.9 })) {}

  async classify(
    request: InstantEvalClassifyRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalJudgement> {
    const index = this.requests.length;
    this.requests.push(request);
    this.signals.push(signal);

    return this.answer({ request, index, ...(signal ? { signal } : {}) });
  }
}

function answerEvery(verdict: Omit<InstantEvalVerdict, "questionId">): Answer {
  return async ({ request }) => ({
    verdicts: request.questions.map((question) => ({ questionId: question.id, ...verdict })),
    inputTokens: TOKENS_PER_TEXT,
    isTextTruncated: false,
  });
}

/** What a judge answers for each kind: a level mean, a distribution, or a probability. */
function verdictOfKind({
  question,
  text,
}: {
  question: InstantEvalClassifyRequest["questions"][number];
  text: string;
}): InstantEvalVerdict {
  if (question.kind === "score") return { questionId: question.id, score: 3.5 };
  if (question.kind === "category") {
    return {
      questionId: question.id,
      label: "billing",
      probabilities: { billing: 0.7, shipping: 0.3 },
    };
  }

  return { questionId: question.id, probability: text === "low" ? 0.3 : 0.8 };
}

function booleanCall(column: string, overrides: Partial<LangWatchQLJudgementCall> = {}) {
  return {
    column,
    function: "eval",
    reads: "probability",
    kind: "boolean",
    instructions: `Is ${column} true?`,
    ...overrides,
  } as LangWatchQLJudgementCall;
}

/** The budget, the spend spine and the order things happened in, all recorded. */
function harness({
  judge = new ScriptedJudge(),
  spentNanoUsd = 0,
  queryTokenBudget = 4_000_000,
  concurrency,
  recordJudgeSpend,
  holdPricing = INSTANT_EVAL_PRICING,
  results,
  gatewayRefusal,
  isSearchRouted = false,
  bounds = { outcome: "unbounded" },
  isOwnDecisionModel = false,
  isFreePlan = true,
}: {
  judge?: ScriptedJudge;
  spentNanoUsd?: number;
  queryTokenBudget?: number;
  concurrency?: number;
  /** The Instant Evals judge's record, which writes the ledger row from its priced fact. */
  recordJudgeSpend?: (input: InstantEvalJudgeSpendRecord) => Promise<void>;
  /** What the judge says a query's hold is priced at: its dearest reachable rate. */
  holdPricing?: InstantEvalPricing;
  /** Where kept results are recalled and written; absent, nothing is kept. */
  results?: EvalResultsRecallService;
  /** What a gateway budget set to block refuses with, once it is reached. */
  gatewayRefusal?: Error;
  /** Whether the project's search router flag is on. */
  isSearchRouted?: boolean;
  /** One request's worst case and the deployed rates; absent, the leaf does not route it. */
  bounds?: Awaited<ReturnType<InstantEvalSearchRoutingService["getQueryBounds"]>>;
  /** Whether the project judges on its own decision model rather than LangWatch's. */
  isOwnDecisionModel?: boolean;
  isFreePlan?: boolean;
} = {}) {
  const events: string[] = [];
  const gatewayAsked: { projectId: string; inFlightUsd?: number }[] = [];
  const priced: InstantEvalJudgeSpendRecord[] = [];
  const records: InstantEvalJudgedSpend[] = [];
  const reservations = MemoryInstantEvalBudgetReservationsRepository.create({ now: () => AT });
  const budget = InstantEvalFreeBudgetService.create({
    peers: {
      findOrganizationId: async () => "org-1",
      getMonthlyMaximum: async () => ({ monthlyMaximumUsd: null }),
      isFreePlan: async () => isFreePlan,
      getSpendTotal: async () => ({ spendNanoUsd: spentNanoUsd }),
    },
    reservations,
    isBounded: true,
    now: () => AT,
  });
  const spend = InstantEvalJudgedSpendService.create({
    peers: {
      findOrganizationId: async () => "org-1",
      judges: {
        recordSpend:
          recordJudgeSpend ??
          (async (input) => {
            priced.push(input);
          }),
      },
      runs: { recordSpendBesideBilled: async () => undefined },
      pricing: INSTANT_EVAL_PRICING,
    },
  });
  const routingAsked: { projectId: string; questions: readonly unknown[] }[] = [];
  const service = InstantEvalQueryJudgingService.create({
    rows: InstantEvalJudgeRowsService.create({
      judge,
      ...(concurrency === undefined ? {} : { concurrency }),
      ...(results ? { results } : {}),
    }),
    budget: {
      reserve: async (input) => {
        events.push(`reserve ${input.priceUsd} with ${judge.requests.length} judged`);
        await budget.reserve(input);
      },
      release: async (input) => {
        events.push(`release after ${priced.length} recorded`);
        await budget.release(input);
      },
      forgetSpent: async (input) => {
        events.push(`forget after ${priced.length} recorded`);
        await budget.forgetSpent(input);
      },
    },
    gatewayBudget: {
      assertWithinGatewayBudget: async (input) => {
        gatewayAsked.push(input);
        if (gatewayRefusal) throw gatewayRefusal;
      },
    },
    spend: {
      recordSpend: async (record) => {
        records.push(record);
        await spend.recordSpend(record);
      },
      recordBeside: (input) => spend.recordBeside(input),
    },
    holdPricing: async () => holdPricing,
    queryTokenBudget,
    searchRouting: {
      isQueryRouted: async (input) => {
        routingAsked.push(input);
        return isSearchRouted;
      },
      getQueryBounds: async () => bounds,
    },
    ownModels: { isOwnDecisionModel: async () => isOwnDecisionModel },
    now: () => AT,
  });

  return { service, judge, events, priced, records, gatewayAsked, routingAsked };
}

async function refusalOf(run: () => Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await run();
  } catch (error) {
    return error as Record<string, unknown>;
  }

  return { code: "no error was thrown" };
}

describe("InstantEvalQueryJudgingService.judgeQuery", () => {
  describe("given a query asking one yes or no question", () => {
    /** @scenario "Either flag routes a judged query; the routed flag alone routes yes or no only" */
    it("asks the routing read about the questions the query asks", async () => {
      const judge = new ScriptedJudge(async ({ request }) => ({
        verdicts: request.questions.map((question) => ({
          questionId: question.id,
          probability: 0.9,
        })),
        inputTokens: TOKENS_PER_TEXT,
        isTextTruncated: false,
      }));
      const { service, routingAsked } = harness({ judge });

      await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("probability")],
        rows: [{ TraceId: "t1", annoyed: "one" }],
      });

      expect(routingAsked).toHaveLength(1);
      expect(routingAsked[0]).toMatchObject({
        projectId: "project-1",
        questions: [{ kind: "boolean" }],
      });
    });
  });

  describe("given each eval function over one row", () => {
    /** @scenario "Each eval function reports the answer its kind names" */
    it("fills each column with the part of the verdict its kind names", async () => {
      const judge = new ScriptedJudge(async ({ request }) => ({
        verdicts: request.questions.map((question) =>
          verdictOfKind({ question, text: request.text }),
        ),
        inputTokens: TOKENS_PER_TEXT,
        isTextTruncated: false,
      }));
      const options = [
        { name: "billing", description: "about money" },
        { name: "shipping", description: "about parcels" },
      ];
      const { service } = harness({ judge });

      const judged = await service.judgeQuery({
        projectId: "project-1",
        judgements: [
          booleanCall("probability"),
          booleanCall("passed", { function: "eval_passed", reads: "passed", threshold: 0.5 }),
          {
            column: "score",
            function: "eval_score",
            reads: "score",
            kind: "score",
            instructions: "How polite?",
            range: { min: 1, max: 5 },
          },
          {
            column: "label",
            function: "eval_category",
            reads: "label",
            kind: "category",
            instructions: "Which topic?",
            options,
          },
          {
            column: "probs",
            function: "eval_category_probs",
            reads: "probabilities",
            kind: "category",
            instructions: "Which topic?",
            options,
          },
        ],
        rows: ["high", "low"].map((text) => ({
          probability: text,
          passed: text,
          score: text,
          label: text,
          probs: text,
        })),
      });

      expect(judged.rows[0]).toEqual({
        probability: 0.8,
        passed: 1,
        score: 3.5,
        label: "billing",
        probs: expect.any(String),
      });
      expect(JSON.parse(String(judged.rows[0]?.probs))).toEqual({ billing: 0.7, shipping: 0.3 });
      expect(judged.rows[1]?.passed).toBe(0);
    });
  });

  describe("given three questions over the same text", () => {
    /** @scenario "Three questions over one text cost one classifier request per row" */
    it("asks them in one request and answers each column from its own question", async () => {
      const { service, judge } = harness({
        judge: new ScriptedJudge(async ({ request }) => ({
          verdicts: request.questions.map((question, at) => ({
            questionId: question.id,
            probability: (at + 1) / 10,
          })),
          inputTokens: TOKENS_PER_TEXT,
          isTextTruncated: false,
        })),
      });

      const judged = await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("a"), booleanCall("b"), booleanCall("c")],
        rows: [{ a: "the conversation", b: "the conversation", c: "the conversation" }],
      });

      expect(judge.requests).toHaveLength(1);
      expect(judge.requests[0]?.questions.map((question) => question.id)).toEqual(["a", "b", "c"]);
      expect(judged.rows).toEqual([{ a: 0.1, b: 0.2, c: 0.3 }]);
    });
  });

  describe("given a send that was given up on before its usage came back", () => {
    /** @scenario "A send given up on while judging a run or a query is billed beside it" */
    it("bills it as a spend of its own, beside the query's", async () => {
      const spent = { inputTokens: 40, outputTokens: 2, costNanoUsd: 900 };
      const { service, priced } = harness({
        judge: new ScriptedJudge(async ({ request }) => {
          request.onLateSpend?.(spent);
          return {
            verdicts: request.questions.map(({ id }) => ({ questionId: id, probability: 0.9 })),
            inputTokens: TOKENS_PER_TEXT,
            isTextTruncated: false,
          };
        }),
      });

      await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("annoyed")],
        rows: [{ annoyed: "one" }],
      });

      expect(priced).toHaveLength(2);
      expect(priced).toContainEqual(expect.objectContaining({ ...spent, routedInputTokens: 40 }));
      expect(new Set(priced.map((record) => record.requestId)).size).toBe(2);
    });
  });

  describe("given a routed query whose every text failed", () => {
    const failing = (costNanoUsd: number) =>
      harness({
        judge: new ScriptedJudge(async () => {
          throw new InstantEvalJudgeStoppedError({
            inputTokens: 40,
            costNanoUsd,
            cause: new Error("the provider went away"),
          });
        }),
      });
    const query = {
      projectId: "project-1",
      judgements: [booleanCall("annoyed")],
      rows: [{ annoyed: "one" }],
    };

    /** @scenario "A judged query that fails after paid sends is charged for them" */
    it("records what its paid sends cost as the query's spend", async () => {
      const { service, records } = failing(900);

      await expect(service.judgeQuery(query)).rejects.toThrow(/stopped by its caller/);

      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ costNanoUsd: 900 });
    });

    /** @scenario "A judged query that fails after paid sends is charged for them" */
    it("records none when nothing was paid", async () => {
      const { service, records } = failing(0);

      await expect(service.judgeQuery(query)).rejects.toThrow(/stopped by its caller/);

      expect(records).toEqual([]);
    });
  });

  describe("given two different texts in one row", () => {
    /** @scenario "Two different texts in one statement are two requests per row" */
    it("sends one request per text", async () => {
      const { service, judge } = harness();

      await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("conversation"), booleanCall("digest")],
        rows: [{ conversation: "the conversation", digest: "the digest" }],
      });

      expect(judge.requests.map((request) => request.text)).toEqual([
        "the conversation",
        "the digest",
      ]);
    });
  });

  describe("given rows that would send more tokens than one query may", () => {
    /** @scenario "A query whose text volume exceeds the per-query budget is refused" */
    it("refuses by the code whose remediation points at a job, judging nothing", async () => {
      const { service, judge } = harness({ queryTokenBudget: 10 });

      const refusal = await refusalOf(() =>
        service.judgeQuery({
          projectId: "project-1",
          judgements: [booleanCall("annoyed")],
          rows: [{ annoyed: "a conversation long enough to cost more than ten tokens to judge" }],
        }),
      );

      expect(refusal.code).toBe("instant_eval_query_budget_exceeded");
      expect(refusal.meta).toEqual({ estimatedTokens: expect.any(Number), budget: 10 });
      expect(judge.requests).toHaveLength(0);
    });
  });

  describe("given questions that alone fill the judge's state", () => {
    /** @scenario "Questions that leave no room for text are refused before anything is judged" */
    it("refuses with instant_eval_questions_too_long and sends nothing", async () => {
      const { service, judge } = harness();
      const instructions = "x".repeat(INSTANT_EVAL_CLASSIFIER_LIMITS.stateTokens * 8);

      const refusal = await refusalOf(() =>
        service.judgeQuery({
          projectId: "project-1",
          judgements: [booleanCall("annoyed", { instructions })],
          rows: [{ annoyed: "the conversation" }],
        }),
      );

      expect(refusal.code).toBe("instant_eval_questions_too_long");
      expect(judge.requests).toHaveLength(0);
    });
  });

  describe("given a classifier that refuses every request", () => {
    /** @scenario "A classifier that fails for the whole query is a platform refusal" */
    it("refuses the query as the provider's fault rather than answering nulls", async () => {
      const { service } = harness({
        judge: new ScriptedJudge(async () => {
          throw new Error("upstream 500");
        }),
      });

      const refusal = await refusalOf(() =>
        service.judgeQuery({
          projectId: "project-1",
          judgements: [booleanCall("annoyed")],
          rows: [{ annoyed: "one" }, { annoyed: "two" }],
        }),
      );

      expect(refusal.code).toBe("instant_eval_classifier_unavailable");
      expect(refusal.fault).toBe("provider");
    });
  });

  describe("given a classifier that refuses one row of five", () => {
    /** @scenario "A row the classifier could not judge is skipped rather than guessed" */
    /** @scenario "A text the classifier failed on is skipped, not reported as a missing key" */
    it("leaves that row null, counts it skipped and answers the other four", async () => {
      const { service } = harness({
        judge: new ScriptedJudge(async ({ request }) => {
          if (request.text === "row-3") throw new Error("upstream 500");

          return answerEvery({ probability: 0.6 })({ request, index: 0 });
        }),
      });

      const judged = await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("annoyed")],
        rows: [1, 2, 3, 4, 5].map((row) => ({ annoyed: `row-${row}` })),
      });

      expect(judged.rows.map((row) => row.annoyed)).toEqual([0.6, 0.6, null, 0.6, 0.6]);
      expect(judged.skipped).toEqual({ classifier_failed: 1 });
      expect(judged.cancellation).toBeUndefined();
    });
  });

  describe("given a caller that cancels after one row was answered", () => {
    /** @scenario "A cancelled query stops judging instead of paying out the rest" */
    /** @scenario "A cancelled query keeps the judgements it made" */
    it("stops, keeps and bills the answered verdict, and names the unjudged rows", async () => {
      const controller = new AbortController();
      const judge = new ScriptedJudge(async ({ request, index, signal }) => {
        if (index === 0) return answerEvery({ probability: 0.7 })({ request, index });
        controller.abort();
        signal?.throwIfAborted();

        return answerEvery({ probability: 0.1 })({ request, index });
      });
      const { service, records } = harness({ judge, concurrency: 1 });

      const judged = await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("annoyed")],
        rows: [{ annoyed: "one" }, { annoyed: "two" }, { annoyed: "three" }],
        signal: controller.signal,
      });

      expect(judge.requests).toHaveLength(2);
      expect(judge.signals[1]?.aborted).toBe(true);
      expect(judged.rows.map((row) => row.annoyed)).toEqual([0.7, null, null]);
      expect(judged.cancellation).toEqual({ unjudgedRows: [1, 2] });
      expect(records.map((record) => record.inputTokens)).toEqual([TOKENS_PER_TEXT]);
    });
  });

  describe("given a routed call stopped after some of its calls were paid", () => {
    /** @scenario "A caller's stop keeps the legs already paid billed" */
    it("bills what the stopped call's paid legs spent with the answered rows", async () => {
      const controller = new AbortController();
      const judge = new ScriptedJudge(async ({ request, index }) => {
        if (index === 0) return answerEvery({ probability: 0.7 })({ request, index });
        controller.abort();
        throw new InstantEvalJudgeStoppedError({
          inputTokens: 40,
          costNanoUsd: 0,
          cause: controller.signal.reason,
        });
      });
      const { service, records } = harness({ judge, concurrency: 1 });

      const judged = await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("annoyed")],
        rows: [{ annoyed: "one" }, { annoyed: "two" }],
        signal: controller.signal,
      });

      expect(judged.cancellation).toEqual({ unjudgedRows: [1] });
      expect(records.map((record) => record.inputTokens)).toEqual([TOKENS_PER_TEXT + 40]);
      expect(records[0]).toMatchObject({ routedInputTokens: 40, costNanoUsd: 0 });
    });

    /** @scenario "A run's or a query's spend record keeps the output tokens its judgements reported" */
    it("records the stopped call's paid output tokens beside the answered rows' ones", async () => {
      const controller = new AbortController();
      const judge = new ScriptedJudge(async ({ request, index }) => {
        if (index === 0) {
          const answered = await answerEvery({ probability: 0.7 })({ request, index });
          return { ...answered, outputTokens: 3 };
        }
        controller.abort();
        throw new InstantEvalJudgeStoppedError({
          inputTokens: 40,
          outputTokens: 9,
          costNanoUsd: 0,
          cause: controller.signal.reason,
        });
      });
      const { service, records } = harness({ judge, concurrency: 1 });

      await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("annoyed")],
        rows: [{ annoyed: "one" }, { annoyed: "two" }],
        signal: controller.signal,
      });

      expect(records[0]).toMatchObject({ inputTokens: TOKENS_PER_TEXT + 40, outputTokens: 12 });
    });
  });

  describe("given routed and unrouted judgements in one batch", () => {
    /** @scenario "Routed and unrouted tokens are billed separately" */
    it("records a routed cost that covers no input tokens, apart from the unrouted ones", async () => {
      const judge = new ScriptedJudge(async ({ request, index }) => {
        const judgement = await answerEvery({ probability: 0.7 })({ request, index });
        return index === 0 ? { ...judgement, inputTokens: 0, costNanoUsd: 5000 } : judgement;
      });
      const { service, records } = harness({ judge, concurrency: 1 });

      await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("annoyed")],
        rows: [{ annoyed: "one" }, { annoyed: "two" }],
      });

      expect(records[0]).toMatchObject({
        inputTokens: TOKENS_PER_TEXT,
        costNanoUsd: 5000,
        routedInputTokens: 0,
      });
    });

    /** @scenario "A routed cost with no input tokens is still billed" */
    it("records a query whose routed judgements cost something but carried no input tokens", async () => {
      const judge = new ScriptedJudge(async ({ request, index }) => {
        const judgement = await answerEvery({ probability: 0.7 })({ request, index });
        return { ...judgement, inputTokens: 0, costNanoUsd: 5000 };
      });
      const { service, records } = harness({ judge, concurrency: 1 });

      await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("annoyed")],
        rows: [{ annoyed: "one" }, { annoyed: "two" }],
      });

      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ inputTokens: 0, costNanoUsd: 10_000 });
    });

    /** @scenario "A routed judgement is priced from the summed cost of every call" */
    it("counts a routed judgement that cost nothing as routed tokens, apart from the unrouted ones", async () => {
      const judge = new ScriptedJudge(async ({ request, index }) => {
        const judgement = await answerEvery({ probability: 0.7 })({ request, index });
        return index === 0 ? { ...judgement, costNanoUsd: 0 } : judgement;
      });
      const { service, records } = harness({ judge, concurrency: 1 });

      await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("annoyed")],
        rows: [{ annoyed: "one" }, { annoyed: "two" }],
      });

      expect(records[0]).toMatchObject({
        inputTokens: 2 * TOKENS_PER_TEXT,
        costNanoUsd: 0,
        routedInputTokens: TOKENS_PER_TEXT,
      });
    });
  });

  describe("given rows whose every key resolved to no text", () => {
    /** @scenario "A query that judged nothing reports no spend" */
    it("judges nothing and records no spend", async () => {
      const { service, judge, records } = harness();

      await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("annoyed")],
        rows: [{ annoyed: null }, { annoyed: "" }],
      });

      expect(judge.requests).toHaveLength(0);
      expect(records).toHaveLength(0);
    });
  });

  describe("given a query that judged three conversations", () => {
    /** @scenario "One spend record is reported per query" */
    /** @scenario "A synchronous query is one confirmed spend record with a fresh id" */
    it("records one spend for the project through the judge, under a fresh id naming no run", async () => {
      const { service, records, priced } = harness();

      await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("annoyed")],
        rows: [{ annoyed: "one" }, { annoyed: "two" }, { annoyed: "three" }],
      });

      expect(records).toEqual([
        {
          projectId: "project-1",
          inputTokens: 3 * TOKENS_PER_TEXT,
          requests: 3,
          holdId: expect.stringMatching(/^query:/),
          occurredAt: AT,
        },
      ]);
      expect(priced).toHaveLength(1);
      expect(priced[0]).toMatchObject({
        organizationId: "org-1",
        inputTokens: 3 * TOKENS_PER_TEXT,
        requests: 3,
      });
      expect(priced[0]?.requestId.startsWith("instantevalquery")).toBe(true);
      expect(priced[0]).not.toHaveProperty("runId");
    });
  });

  describe("given a free organization that has spent its budget", () => {
    /** @scenario "At the budget a synchronous judged query is refused" */
    it("refuses with instant_eval_free_budget_exhausted before anything is judged", async () => {
      const { service, judge } = harness({ spentNanoUsd: 1 * NANO });

      const refusal = await refusalOf(() =>
        service.judgeQuery({
          projectId: "project-1",
          judgements: [booleanCall("annoyed")],
          rows: [{ annoyed: "one" }],
        }),
      );

      expect(refusal.code).toBe("instant_eval_free_budget_exhausted");
      expect(judge.requests).toHaveLength(0);
    });
  });

  describe("given a project whose gateway budget set to block is reached", () => {
    /** @scenario "A judged query is refused once a blocking budget is reached" */
    it("refuses with instant_eval_gateway_budget_exceeded before anything is held or judged", async () => {
      const { service, judge, events, gatewayAsked } = harness({
        gatewayRefusal: new InstantEvalGatewayBudgetExceededError({
          budgetId: "budget-1",
          scope: "organization",
          window: "month",
          limitUsd: 100,
          spentUsd: 100,
        }),
      });

      const refusal = await refusalOf(() =>
        service.judgeQuery({
          projectId: "project-1",
          judgements: [booleanCall("annoyed")],
          rows: [{ annoyed: "one" }],
        }),
      );

      expect(refusal.code).toBe("instant_eval_gateway_budget_exceeded");
      expect(gatewayAsked).toEqual([{ projectId: "project-1" }]);
      expect(events).toEqual([]);
      expect(judge.requests).toHaveLength(0);
    });
  });

  describe("given a free organization under its budget", () => {
    /** @scenario "A judged query holds its ceiling while it judges" */
    it("holds the whole query token budget's price first and hands it to the spend row", async () => {
      const { service, events, records } = harness({ queryTokenBudget: 1_000 });

      await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("annoyed")],
        rows: [{ annoyed: "one" }],
      });

      const ceiling = instantEvalPriceUsd({ costUsd: instantEvalCostUsd({ inputTokens: 1_000 }) });
      // The judge's spend row releases the hold the record names, once it counts the spend; the
      // cached spend is forgotten at once, so the next estimate reads the ledger again.
      expect(events).toEqual([`reserve ${ceiling} with 0 judged`, "forget after 1 recorded"]);
      expect(records[0]?.holdId).toMatch(/^query:/);
    });

    /** @scenario "A judged query is held at the dearest rate a route can reach" */
    it("holds at the dearest rate a routed call could reach, as the judge names it", async () => {
      const holdPricing = { usdPerMillionInputTokens: 3, markup: 1.3 };
      const { service, events } = harness({ queryTokenBudget: 1_000, holdPricing });

      await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("annoyed")],
        rows: [{ annoyed: "one" }],
      });

      const ceiling = instantEvalPriceUsd({
        costUsd: instantEvalCostUsd({ inputTokens: 1_000, pricing: holdPricing }),
        pricing: holdPricing,
      });
      expect(events[0]).toBe(`reserve ${ceiling} with 0 judged`);
    });

    it("keeps the hold when the spend could not be recorded, still answering", async () => {
      const { service, events } = harness({
        recordJudgeSpend: async () => {
          throw new Error("spend spine down");
        },
      });

      const judged = await service.judgeQuery({
        projectId: "project-1",
        judgements: [booleanCall("annoyed")],
        rows: [{ annoyed: "one" }],
      });

      expect(judged.rows).toEqual([{ annoyed: 0.9 }]);
      expect(events.filter((event) => event.startsWith("release"))).toEqual([]);
    });
  });

  describe("given the search router flag", () => {
    const query = {
      projectId: "project-1",
      judgements: [booleanCall("annoyed")],
      rows: [{ annoyed: "one" }, { annoyed: "two" }],
    };

    /** @scenario "With the search router flag off a judged query sends no route" */
    it("sends no route and no ceiling while the flag is off, and holds at the hold rate", async () => {
      const { service, judge, events } = harness({ queryTokenBudget: 1_000 });

      await service.judgeQuery(query);

      expect(judge.requests).toHaveLength(2);
      for (const request of judge.requests) {
        expect(request).not.toHaveProperty("route");
        expect(request).not.toHaveProperty("costCeiling");
      }
      const hold = instantEvalPriceUsd({ costUsd: instantEvalCostUsd({ inputTokens: 1_000 }) });
      expect(events[0]).toBe(`reserve ${hold} with 0 judged`);
    });

    /** @scenario "With the search router flag on a judged query is routed under its cost ceiling" */
    it("sends the search route and one shared ceiling, held at the ceiling times the markup", async () => {
      const judge = new ScriptedJudge(async ({ request }) => ({
        verdicts: request.questions.map((question) => ({
          questionId: question.id,
          probability: 1,
        })),
        inputTokens: TOKENS_PER_TEXT,
        costNanoUsd: 7_000,
        isTextTruncated: false,
      }));
      const { service, events, records } = harness({ judge, isSearchRouted: true });

      await service.judgeQuery(query);

      expect(judge.requests.map((request) => request.route)).toEqual([
        { job: "search" },
        { job: "search" },
      ]);
      const [first, second] = judge.requests;
      expect(first?.costCeiling).toBeDefined();
      expect(second?.costCeiling).toBe(first?.costCeiling);
      // 4,000,000 budget tokens at 0.15 per million is a 0.60 USD ceiling, 0.78 at the markup.
      expect(events[0]).toBe("reserve 0.78 with 0 judged");
      // One record, priced from the summed routed cost.
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        inputTokens: 2 * TOKENS_PER_TEXT,
        costNanoUsd: 14_000,
        routedInputTokens: 2 * TOKENS_PER_TEXT,
      });
    });

    /** @scenario "A project on its own decision model is not held at the routed ceiling" */
    it("sends no route for a project on its own decision model, so a free organization under 0.78 USD left still runs", async () => {
      // 0.50 USD of the 1 USD free budget is left: the 0.2184 hold fits, the 0.78 ceiling does not.
      const { service, judge, events } = harness({
        isSearchRouted: true,
        isOwnDecisionModel: true,
        spentNanoUsd: 0.5 * NANO,
      });

      const judged = await service.judgeQuery(query);

      expect(judged.rows).toEqual([{ annoyed: 0.9 }, { annoyed: 0.9 }]);
      for (const request of judge.requests) {
        expect(request).not.toHaveProperty("route");
        expect(request).not.toHaveProperty("costCeiling");
      }
      const hold = instantEvalPriceUsd({ costUsd: instantEvalCostUsd({ inputTokens: 4_000_000 }) });
      expect(events[0]).toBe(`reserve ${hold} with 0 judged`);
    });

    /** @scenario "With the search router flag on a judged query is routed under its cost ceiling" */
    it("stops sending once the query's ceiling holds no more, so it never spends past it", async () => {
      // Each send holds and bills 0.40 USD: the second does not fit a 0.60 USD ceiling.
      const sendNanoUsd = 400_000_000;
      const judge = new ScriptedJudge(async ({ request }) => {
        const ceiling = request.costCeiling;
        if (!ceiling || !(await ceiling.hold(sendNanoUsd))) {
          return {
            verdicts: [],
            skippedReason: "query_cost_ceiling",
            inputTokens: 0,
            isTextTruncated: false,
          };
        }
        ceiling.settle({ heldNanoUsd: sendNanoUsd, costNanoUsd: sendNanoUsd });
        return {
          verdicts: request.questions.map((question) => ({
            questionId: question.id,
            probability: 1,
          })),
          inputTokens: TOKENS_PER_TEXT,
          costNanoUsd: sendNanoUsd,
          isTextTruncated: false,
        };
      });
      const { service, records } = harness({ judge, isSearchRouted: true, concurrency: 1 });

      const judged = await service.judgeQuery(query);

      expect(judged.rows).toEqual([{ annoyed: 1 }, { annoyed: null }]);
      expect(judged.skipped).toEqual({ query_cost_ceiling: 1 });
      expect(records[0]).toMatchObject({ costNanoUsd: sendNanoUsd });
    });

    /** @scenario "A send that fits only once sends in flight settle waits for them" */
    it("skips no row of many long rows judged at once while their real cost stays under the ceiling", async () => {
      // A long row on the search route holds about 0.0076 USD and bills about 0.0024 USD: 128 holds
      // at once pass the 0.60 USD ceiling, while the 200 rows' real cost (0.48 USD) does not.
      const worstNanoUsd = 7_600_000;
      const billedNanoUsd = 2_400_000;
      const judge = new ScriptedJudge(async ({ request }) => {
        const ceiling = request.costCeiling;
        if (!ceiling || !(await ceiling.hold(worstNanoUsd))) {
          return {
            verdicts: [],
            skippedReason: "query_cost_ceiling",
            inputTokens: 0,
            isTextTruncated: false,
          };
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
        ceiling.settle({ heldNanoUsd: worstNanoUsd, costNanoUsd: billedNanoUsd });
        return {
          verdicts: request.questions.map((question) => ({
            questionId: question.id,
            probability: 1,
          })),
          inputTokens: TOKENS_PER_TEXT,
          costNanoUsd: billedNanoUsd,
          isTextTruncated: false,
        };
      });
      const { service } = harness({ judge, isSearchRouted: true, concurrency: 128 });
      const rows = Array.from({ length: 200 }, (_, at) => ({ annoyed: `row ${at}` }));

      const judged = await service.judgeQuery({ ...query, rows });

      expect(judge.requests).toHaveLength(200);
      expect(judged.skipped ?? {}).toEqual({});
      expect(judged.rows.every((row) => row.annoyed === 1)).toBe(true);
    });
  });

  describe("given a statement that asks nothing", () => {
    it("holds nothing and judges nothing", async () => {
      const { service, events, judge } = harness();

      const judged = await service.judgeQuery({
        projectId: "project-1",
        judgements: [],
        rows: [{ annoyed: "one" }],
      });

      expect(judged).toEqual({ rows: [{ annoyed: "one" }], skipped: {} });
      expect(events).toEqual([]);
      expect(judge.requests).toHaveLength(0);
    });
  });
  describe("given a query whose eval() reads a trace's text, with results kept", () => {
    const traceCall = booleanCall("annoyed", {
      judgedText: { function: "llm_readable_trace", keyKind: "trace" },
    });
    const traceRows = [
      { TraceId: "trace-1", OccurredAt: "2026-10-06 09:00:00.000", annoyed: "hello" },
    ];
    const keptResults = () => {
      const kept = MemoryEvalResultsRepository.create();
      const results = EvalResultsRecallService.create({
        results: kept,
        peers: {
          isReleased: async () => true,
          judgeModelOf: async () => "langwatch/instant-evals",
          retentionDaysOf: async () => 30,
        },
        now: () => AT.epochMilliseconds,
      });
      return { kept, results };
    };

    /** @scenario "A quick eval() ask's results name the query" */
    it("names an ask by the query's own id", async () => {
      const { kept, results } = keptResults();
      const { service } = harness({ results });

      await service.judgeQuery({
        projectId: "project-1",
        judgements: [traceCall],
        rows: traceRows,
      });

      const [row] = kept.findAll();
      expect(row?.Source).toBe("ask");
      expect(row?.SourceId).toMatch(/^query:/);
    });

    /** @scenario "A dashboard widget's results name the widget" */
    it("names a widget's query by the widget", async () => {
      const { kept, results } = keptResults();
      const { service } = harness({ results });

      await service.judgeQuery({
        projectId: "project-1",
        judgements: [traceCall],
        rows: traceRows,
        source: { kind: "dashboard", id: "widget-1" },
      });

      expect(kept.findAll().map((row) => [row.Source, row.SourceId])).toEqual([
        ["dashboard", "widget-1"],
      ]);
    });

    it("records no spend for a query every cell of which was recalled", async () => {
      const { results } = keptResults();
      const first = harness({ results });
      await first.service.judgeQuery({
        projectId: "project-1",
        judgements: [traceCall],
        rows: traceRows,
      });
      const again = harness({ results });

      const judged = await again.service.judgeQuery({
        projectId: "project-1",
        judgements: [traceCall],
        rows: traceRows,
      });

      expect(judged.rows[0]?.annoyed).toBe(0.9);
      expect(again.judge.requests).toHaveLength(0);
      expect(again.records).toEqual([]);
    });
  });
});

describe("given a routed query whose rows and prices size its ceiling", () => {
  const query = {
    projectId: "project-1",
    judgements: [booleanCall("annoyed")],
    rows: [{ annoyed: "one" }, { annoyed: "two" }],
  };

  /** @scenario "A routed query's ceiling comes from its rows and the deployed prices" */
  it.each([
    // Two sends at once, far under the 0.60 USD of the whole token budget.
    { name: "a small query", rowCount: 2, ceilingUsd: 2 * 0.0077 },
    // Room for 78 sends at once, not for all 200.
    { name: "many rows", rowCount: 200, ceilingUsd: 0.6 },
  ])("sizes $name to its sends, and holds it at that", async ({ rowCount, ceilingUsd }) => {
    const { service, events } = harness({
      isSearchRouted: true,
      bounds: {
        outcome: "bounded",
        oneRequestNanoUsd: 7_700_000,
        rates: { usdPerMillionTokens: 0.15, usdPerMillionQuestions: 300 },
      },
    });
    const rows = Array.from({ length: rowCount }, (_, at) => ({ annoyed: `row ${at}` }));

    await service.judgeQuery({ ...query, rows });

    const held = Number(events[0]?.split(" ")[1]);
    expect(held).toBeCloseTo(ceilingUsd * INSTANT_EVAL_PRICING.markup, 9);
  });

  /** @scenario "A routed query's ceiling comes from its rows and the deployed prices" */
  it("sizes a query by what an LLM asked first reads of its texts", async () => {
    const { service, events } = harness({
      isSearchRouted: true,
      bounds: {
        outcome: "bounded",
        oneRequestNanoUsd: 0,
        rates: { usdPerMillionTokens: 0.15, usdPerMillionQuestions: 0 },
        judgedTokens: 5_000_000,
      },
    });

    await service.judgeQuery(query);

    const held = Number(events[0]?.split(" ")[1]);
    expect(held).toBeCloseTo(0.75 * INSTANT_EVAL_PRICING.markup, 9);
  });

  /** @scenario "A routed query's ceiling comes from its rows and the deployed prices" */
  it("goes past the flat ceiling where the prices say its rows cost more, so none is skipped", async () => {
    // Half a dollar a question: two rows cost 1 USD, which 0.60 USD would stop at the second.
    const sendNanoUsd = 0.5 * NANO;
    const judge = new ScriptedJudge(async ({ request }) => {
      const isHeld = await request.costCeiling?.hold(sendNanoUsd);
      request.costCeiling?.settle({ heldNanoUsd: sendNanoUsd, costNanoUsd: sendNanoUsd });
      return {
        ...(await answerEvery({ probability: 1 })({ request, index: 0 })),
        costNanoUsd: sendNanoUsd,
        ...(isHeld ? {} : { skippedReason: "query_cost_ceiling" as const }),
      };
    });
    const { service } = harness({
      judge,
      isSearchRouted: true,
      isFreePlan: false,
      bounds: {
        outcome: "bounded",
        oneRequestNanoUsd: sendNanoUsd,
        rates: { usdPerMillionTokens: 0.15, usdPerMillionQuestions: 500_000 },
      },
    });

    const judged = await service.judgeQuery(query);

    expect(judged.skipped).toEqual({});
  });
});
