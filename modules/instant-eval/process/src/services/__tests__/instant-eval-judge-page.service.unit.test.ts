/**
 * Judging one page: what it sends, what it writes, and where it says the next
 * page starts — including when a stop reaches it part way.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import { HandledError } from "@langwatch/handled-error";
import {
  InstantEvalDecisionModelKeyInvalidError,
  InstantEvalDecisionModelNotFoundError,
  InstantEvalGatewayBudgetExceededError,
  instantEvalPageJudgedEventDataSchema,
} from "@langwatch/instant-eval-contract";
import {
  INSTANT_EVAL_PRICING,
  estimateInstantEvalRequestTokens,
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  InstantEvalClassifierUnavailableError,
  InstantEvalFreeBudgetExhaustedError,
  InstantEvalJudgeStoppedError,
  instantEvalCostUsd,
  instantEvalSkipped,
  NANO_USD_PER_USD,
  type InstantEvalJudgeApi,
  type InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { instantEvalRunRow } from "../../__tests__/instant-eval.fixtures.ts";
import type {
  InstantEvalClassifyRequest,
  InstantEvalJudgeChannel,
} from "../../channels/instant-eval-judging.channel.ts";
import { context, running } from "../../eventing/__tests__/instant-eval-process.fixtures.ts";
import {
  instantEvalJudgePageIntentSchema,
  instantEvalProcessEventViewSchema,
} from "../../eventing/instant-eval-processing-data.process.ts";
import { handleInstantEvalPageJudged } from "../../eventing/instant-eval-processing-evolution.process.ts";
import type { InstantEvalCancellationRepository } from "../../repositories/instant-eval-cancellation.repository.ts";
import type { InstantEvalJudgmentRecord } from "../../repositories/instant-eval-judgments.repository.ts";
import type { InstantEvalPageAttemptsRepository } from "../../repositories/instant-eval-page-attempts.repository.ts";
import { MemoryEvalResultsRepository } from "../../repositories/memory/memory.eval-results.repository.ts";
import { MemoryInstantEvalPageAttemptsRepository } from "../../repositories/memory/memory.instant-eval-page-attempts.repository.ts";
import { MemoryInstantEvalRunRepository } from "../../repositories/memory/memory.instant-eval-run.repository.ts";
import {
  INSTANT_EVAL_CANCEL_POLL_MS,
  INSTANT_EVAL_PAGE_SETTLE_MS,
} from "../../rules/instant-eval-page-stop.rules.ts";
import type {
  InstantEvalKeyPage,
  InstantEvalRowKey,
} from "../../rules/instant-eval-row-keys.rules.ts";
import { EvalResultsRecallService } from "../eval-results-recall.service.ts";
import type { InstantEvalTextSource } from "../instant-eval-estimate.service.ts";
import { InstantEvalJudgePageService } from "../instant-eval-judge-page.service.ts";
import type { InstantEvalJudgedSpendService } from "../instant-eval-judged-spend.service.ts";
import type { InstantEvalRowSourceService } from "../instant-eval-row-source.service.ts";
import { InstantEvalRunContextService } from "../instant-eval-run-context.service.ts";

const PROJECT_ID = "project-1";
const RUN_ID = "run-1";
const AT = Temporal.Instant.from("2026-09-18T10:00:00Z");
const PROTECTIONS = {
  catalogue: { permissions: [] },
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
} as const;

const QUESTION = {
  id: "annoyed",
  function: "eval_boolean",
  kind: "boolean",
  reads: "probability",
  question: { id: "annoyed", kind: "boolean", instructions: "was the customer annoyed?" },
};

const SECOND_QUESTION = {
  ...QUESTION,
  id: "polite",
  question: { id: "polite", kind: "boolean", instructions: "was the agent polite?" },
};

const INPUT = {
  runId: RUN_ID,
  projectId: PROJECT_ID,
  page: 0,
  afterTraceId: null,
  afterSpanId: null,
  pageSize: 500,
  remaining: 1_000,
  keyColumns: [] as readonly string[],
  deadlineAt: null,
};

function rowKey(traceId: string, spanId = ""): InstantEvalRowKey {
  return { traceId, threadId: "thread-1", spanId, occurredAt: null };
}

/** The key pass, answering one fixed page and recording what it was asked. */
class ScriptedKeys implements Pick<InstantEvalRowSourceService, "keys"> {
  readonly asked: { limit: number }[] = [];

  constructor(private readonly page: InstantEvalKeyPage) {}

  async keys(input: { limit: number }): Promise<InstantEvalKeyPage> {
    this.asked.push({ limit: input.limit });

    return this.page;
  }
}

/** The whole selection's keys in order, cut into pages after a cursor as the key pass does. */
class PagedKeys implements Pick<InstantEvalRowSourceService, "keys"> {
  constructor(private readonly all: readonly InstantEvalRowKey[]) {}

  async keys(input: {
    limit: number;
    after?: { traceId: string; spanId: string | null };
  }): Promise<InstantEvalKeyPage> {
    const { after } = input;
    // A page's cursor names no span for a row that has none; the key holds an empty one.
    const isAfter = (key: InstantEvalRowKey) =>
      key.traceId === after?.traceId && key.spanId === (after.spanId ?? "");
    const start = after ? this.all.findIndex(isAfter) + 1 : 0;
    const end = start + input.limit;

    return { keys: this.all.slice(start, end), hasMore: end < this.all.length };
  }
}

/** The extraction half, answering the page's rows with their texts in place. */
class ScriptedTexts implements InstantEvalTextSource {
  readonly asked: string[][] = [];

  constructor(private readonly rows: readonly Record<string, unknown>[]) {}

  async texts(input: { traceIds: readonly string[] }): Promise<readonly Record<string, unknown>[]> {
    this.asked.push([...input.traceIds]);

    return this.rows;
  }
}

type Answer = (input: {
  request: InstantEvalClassifyRequest;
  index: number;
  signal?: AbortSignal;
}) => Promise<InstantEvalJudgement>;

/** The judge, answering per request so a test can fail or hang one of them. */
class ScriptedJudge implements InstantEvalJudgeChannel {
  readonly limits = INSTANT_EVAL_CLASSIFIER_LIMITS;
  readonly pricing = INSTANT_EVAL_PRICING;
  readonly requests: InstantEvalClassifyRequest[] = [];

  constructor(private readonly answer: Answer) {}

  async classify(
    request: InstantEvalClassifyRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalJudgement> {
    const index = this.requests.length;
    this.requests.push(request);

    return this.answer({ request, index, ...(signal ? { signal } : {}) });
  }
}

/** The judgements written, kept as they were handed over. */
class CapturedJudgments {
  readonly written: InstantEvalJudgmentRecord[][] = [];

  constructor(private readonly onInsert?: () => void) {}

  async insert(records: readonly InstantEvalJudgmentRecord[]): Promise<void> {
    this.onInsert?.();
    this.written.push([...records]);
  }
}

/** A cancel nobody has asked for until a test asks for it. */
class ScriptedCancellation implements InstantEvalCancellationRepository {
  isCancelled = false;
  reads = 0;

  async request(): Promise<void> {
    this.isCancelled = true;
  }

  async isRequested(): Promise<boolean> {
    this.reads += 1;

    return this.isCancelled;
  }
}

function judged(probability: number, inputTokens = 100): InstantEvalJudgement {
  return {
    verdicts: [{ questionId: "annoyed", probability }],
    inputTokens,
    isTextTruncated: false,
  };
}

async function judging({
  keyPage = { keys: [], hasMore: false },
  keySource = new ScriptedKeys(keyPage),
  rows,
  answer = async () => judged(0.9),
  questions = [QUESTION],
  cancellation = new ScriptedCancellation(),
  pageAttempts = MemoryInstantEvalPageAttemptsRepository.create(),
  concurrency = 4,
  now = () => AT.epochMilliseconds,
  assertWithinBudget = async () => undefined,
  assertWithinGatewayBudget = async () => undefined,
  onInsert,
  runCostUsd = 0,
  runPriceUsd = 0,
  results,
  isOwnDecisionModel = true,
  isReachableOwnDecisionModel = isOwnDecisionModel,
  routing = { routedSearchCall: async () => ({ outcome: "unrouted" as const }) },
}: {
  keyPage?: InstantEvalKeyPage;
  keySource?: Pick<InstantEvalRowSourceService, "keys">;
  rows: readonly Record<string, unknown>[];
  answer?: Answer;
  cancellation?: ScriptedCancellation;
  /** What failed attempts used up of the ceiling. */
  pageAttempts?: InstantEvalPageAttemptsRepository;
  questions?: readonly (typeof QUESTION)[];
  concurrency?: number;
  now?: () => number;
  assertWithinBudget?: (input: { inFlightUsd?: number | undefined }) => Promise<undefined>;
  assertWithinGatewayBudget?: (input: { inFlightUsd?: number | undefined }) => Promise<undefined>;
  onInsert?: () => void;
  /** The running row's routed cost so far; zero on an unrouted run, as on main. */
  runCostUsd?: number;
  /** What was already billed beside the run, on spend rows of its own. */
  runPriceUsd?: number;
  results?: EvalResultsRecallService;
  /** Whether the project judges on its own decision model rather than LangWatch's. */
  isOwnDecisionModel?: boolean;
  /** Whether that own model resolved and is called, rather than unavailable by a setting. */
  isReachableOwnDecisionModel?: boolean;
  /** The leaf's routed read a routed page asks again; absent, the own-model check alone. */
  routing?: {
    routedSearchCall: InstantEvalJudgeApi["routedSearchCall"];
  };
}): Promise<{
  service: InstantEvalJudgePageService;
  /** What was billed beside the run's own spend. */
  beside: Parameters<InstantEvalJudgedSpendService["recordBeside"]>[0][];
  judge: ScriptedJudge;
  judgments: CapturedJudgments;
  texts: ScriptedTexts;
  cancellation: ScriptedCancellation;
}> {
  const runs = MemoryInstantEvalRunRepository.create(() => AT);
  await runs.write(
    instantEvalRunRow({
      id: RUN_ID,
      projectId: PROJECT_ID,
      questions,
      plan: questions.map((question) => ({
        column: question.id,
        function: "eval_boolean",
        options: [],
      })),
      tokens: 0,
      costUsd: runCostUsd,
      priceUsd: runPriceUsd,
    }),
  );
  const judge = new ScriptedJudge(answer);
  const judgments = new CapturedJudgments(onInsert);
  const texts = new ScriptedTexts(rows);
  const beside: Parameters<InstantEvalJudgedSpendService["recordBeside"]>[0][] = [];

  return {
    service: InstantEvalJudgePageService.create({
      context: InstantEvalRunContextService.create({
        runs,
        peers: {
          findProjectCaller: async () => ({ id: PROJECT_ID, lwqlKey: "key-1" }),
          resolveProjectProtections: async () => PROTECTIONS,
          isQueryIdentityAvailable: () => true,
        },
      }),
      rowSource: keySource,
      textSource: texts,
      judge,
      judgments,
      cancellation,
      pageAttempts,
      budget: { assertWithinBudget },
      gatewayBudget: { assertWithinGatewayBudget },
      ownModels: {
        isOwnDecisionModel: async () => isOwnDecisionModel,
        isReachableOwnDecisionModel: async () => isReachableOwnDecisionModel,
      },
      concurrency,
      now,
      ...(results ? { results } : {}),
      routing,
      spend: {
        recordBeside: async (input) => {
          beside.push(input);
        },
      },
    }),
    beside,
    judge,
    judgments,
    texts,
    cancellation,
  };
}

describe("given a run page of two traces, one already kept", () => {
  describe("when the page is judged", () => {
    /** @scenario "A run keeps every verdict it delivers in its own judgements" */
    it("sends only the other trace, writes both verdicts to the run, and names the run", async () => {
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
      const keptQuestion = {
        ...QUESTION,
        judgedText: { function: "llm_readable_trace", keyKind: "trace" as const },
      };
      const rows = [
        { TraceId: "t1", OccurredAt: "2026-09-18 09:00:00.000", annoyed: "the first" },
        { TraceId: "t2", OccurredAt: "2026-09-18 09:00:00.000", annoyed: "the second" },
      ];
      const earlier = await judging({
        keyPage: { keys: [rowKey("t1")], hasMore: false },
        rows: rows.slice(0, 1),
        results,
        questions: [keptQuestion],
      });
      await earlier.service.judgePage(INPUT);
      const { service, judge, judgments } = await judging({
        keyPage: { keys: [rowKey("t1"), rowKey("t2")], hasMore: false },
        rows,
        answer: async () => judged(0.4),
        results,
        questions: [keptQuestion],
      });

      await service.judgePage(INPUT);

      expect(judge.requests.map((request) => request.text)).toEqual(["the second"]);
      expect(judgments.written[0]).toMatchObject([
        { TraceId: "t1", Status: "judged", Probability: 0.9 },
        { TraceId: "t2", Status: "judged", Probability: 0.4 },
      ]);
      expect(kept.findAll().map((row) => [row.TraceId, row.Source, row.SourceId])).toEqual([
        ["t1", "run", RUN_ID],
        ["t2", "run", RUN_ID],
      ]);
    });
  });
});

describe("given a run page where a passing refusal left one text unsent", () => {
  /** @scenario "A page asks again for the rows a passing refusal left unsent" */
  it("asks for it again and writes every row judged", async () => {
    vi.useFakeTimers();
    try {
      const { service, judge, judgments } = await judging({
        keyPage: { keys: [rowKey("t1"), rowKey("t2")], hasMore: false },
        rows: [
          { TraceId: "t1", annoyed: "the first" },
          { TraceId: "t2", annoyed: "the second" },
        ],
        answer: async ({ index }) =>
          index === 1
            ? { ...instantEvalSkipped("classifier_provider_unavailable"), isUnsent: true }
            : judged(0.9),
      });

      const page = service.judgePage(INPUT);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(await page).toMatchObject({ rows: 2, skipped: 0, requests: 2 });
      expect(judge.requests).toHaveLength(3);
      expect(judgments.written[0]?.map((row) => row.Status)).toEqual(["judged", "judged"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("given a page of rows whose texts were extracted", () => {
  describe("when it is judged", () => {
    it("writes one judgement per row and question, and reports the page's keys", async () => {
      const { service, judgments } = await judging({
        keyPage: { keys: [rowKey("t1"), rowKey("t2")], hasMore: true },
        rows: [
          { TraceId: "t1", annoyed: "the first conversation" },
          { TraceId: "t2", annoyed: "the second conversation" },
        ],
      });

      const outcome = await service.judgePage(INPUT);

      expect(outcome).toMatchObject({
        rows: 2,
        matched: 2,
        failed: 0,
        skipped: 0,
        requests: 2,
        inputTokens: 200,
        cursor: "t2",
        cursorSpanId: null,
        hasNextPage: true,
      });
      expect(judgments.written[0]).toMatchObject([
        { TraceId: "t1", QuestionId: "annoyed", Status: "judged", Passed: 1, Probability: 0.9 },
        { TraceId: "t2", QuestionId: "annoyed", Status: "judged", Passed: 1, Probability: 0.9 },
      ]);
    });

    /** @scenario "A run's or a query's spend record keeps the output tokens its judgements reported" */
    it("reports the output tokens its judgements reported beside the input tokens", async () => {
      const { service } = await judging({
        keyPage: { keys: [rowKey("t1"), rowKey("t2")], hasMore: false },
        rows: [
          { TraceId: "t1", annoyed: "the first conversation" },
          { TraceId: "t2", annoyed: "the second conversation" },
        ],
        answer: async () => ({ ...judged(0.9), outputTokens: 4 }),
      });

      const outcome = await service.judgePage(INPUT);

      expect(outcome).toMatchObject({ inputTokens: 200, outputTokens: 8 });
    });

    it("asks the extraction half only about the traces the page owns", async () => {
      const { service, texts } = await judging({
        keyPage: { keys: [rowKey("t1"), rowKey("t1")], hasMore: false },
        rows: [{ TraceId: "t1", annoyed: "one" }],
      });

      await service.judgePage(INPUT);

      expect(texts.asked).toEqual([["t1"]]);
    });

    /** @scenario "A page drops the rows of a trace it shares with the next page" */
    it("drops a neighbour's span rows before anything is judged", async () => {
      const { service, judge, judgments } = await judging({
        keyPage: { keys: [rowKey("t1", "s1")], hasMore: true },
        rows: [
          { TraceId: "t1", SpanId: "s1", annoyed: "ours" },
          { TraceId: "t1", SpanId: "s2", annoyed: "the next page's" },
        ],
      });

      await service.judgePage(INPUT);

      expect(judge.requests.map((request) => request.text)).toEqual(["ours"]);
      expect(judgments.written[0]).toHaveLength(1);
    });

    it("asks every question about one text in a single request", async () => {
      const { service, judge } = await judging({
        keyPage: { keys: [rowKey("t1")], hasMore: false },
        rows: [{ TraceId: "t1", annoyed: "one text", polite: "one text" }],
        questions: [QUESTION, SECOND_QUESTION],
      });

      await service.judgePage(INPUT);

      expect(judge.requests).toHaveLength(1);
      expect(judge.requests[0]?.questions.map((question) => question.id)).toEqual([
        "annoyed",
        "polite",
      ]);
    });
  });
});

describe("given a statement with two rows per trace", () => {
  describe("when the run is driven to its end with a page that cuts a trace in two", () => {
    /** @scenario "A run over several rows per trace judges every row" */
    it("judges every row once, none skipped by the page boundary", async () => {
      const keys = ["t1", "t2", "t3"].flatMap((traceId) => [
        rowKey(traceId, "s1"),
        rowKey(traceId, "s2"),
      ]);
      const { service, judge } = await judging({
        keySource: new PagedKeys(keys),
        rows: keys.map((key) => ({
          TraceId: key.traceId,
          SpanId: key.spanId,
          annoyed: `${key.traceId}/${key.spanId}`,
        })),
      });

      let input: Parameters<InstantEvalJudgePageService["judgePage"]>[0] = {
        ...INPUT,
        pageSize: 3,
        remaining: keys.length,
        keyColumns: ["SpanId"],
      };
      for (let page = 0; page < keys.length; page += 1) {
        const outcome = await service.judgePage(input);
        if (!outcome.hasNextPage) break;
        input = { ...input, afterTraceId: outcome.cursor, afterSpanId: outcome.cursorSpanId };
      }

      expect(judge.requests.map((request) => request.text).toSorted()).toEqual(
        keys.map((key) => `${key.traceId}/${key.spanId}`),
      );
    });
  });
});

describe("given a judge that declines every text", () => {
  describe("when the page is judged", () => {
    it("writes the rows as skipped, naming the reason it gave", async () => {
      const { service, judgments } = await judging({
        keyPage: { keys: [rowKey("t1")], hasMore: false },
        rows: [{ TraceId: "t1", annoyed: "a conversation" }],
        answer: async () => ({
          verdicts: [],
          skippedReason: "classifier_not_configured" as const,
          inputTokens: 0,
          isTextTruncated: false,
        }),
        isOwnDecisionModel: false,
      });

      const outcome = await service.judgePage(INPUT);

      expect(outcome).toMatchObject({ rows: 1, skipped: 1, failed: 0, matched: 0 });
      expect(judgments.written[0]?.[0]).toMatchObject({
        Status: "skipped",
        Error: "classifier_not_configured",
        Probability: null,
      });
    });
  });
});

/** A unit the own decision model's provider refused for its key. */
const KEY_REFUSED = instantEvalSkipped("classifier_key_invalid");

const TWO_ROWS = {
  keyPage: { keys: [rowKey("t1"), rowKey("t2")], hasMore: true },
  rows: [
    { TraceId: "t1", annoyed: "one" },
    { TraceId: "t2", annoyed: "two" },
  ],
};

describe("given an own decision model whose key is refused for every row", () => {
  describe("when the page is judged", () => {
    /** @scenario "A run page whose every row was refused for the decision model's key fails with that reason" */
    /** @scenario "A run whose own decision model refused the key for every row fails" */
    it("throws the key refusal and writes nothing", async () => {
      const { service, judgments } = await judging({
        ...TWO_ROWS,
        answer: async () => KEY_REFUSED,
      });

      const page = service.judgePage(INPUT);

      await expect(page).rejects.toThrow(InstantEvalDecisionModelKeyInvalidError);
      await expect(page).rejects.toMatchObject({
        code: "instant_eval_decision_model_key_invalid",
        fault: "customer",
      });
      expect(judgments.written).toEqual([]);
    });
  });
});

describe("given an own decision model whose key is refused for only some rows", () => {
  describe("when the page is judged", () => {
    /** @scenario "A run page with only some rows refused for the key, or skipped for another reason, is recorded" */
    it("records the page with the refused rows as skips", async () => {
      const { service, judgments } = await judging({
        ...TWO_ROWS,
        answer: async ({ index }) => (index === 0 ? judged(0.9) : KEY_REFUSED),
        concurrency: 1,
      });

      const outcome = await service.judgePage(INPUT);

      expect(outcome).toMatchObject({ rows: 2, matched: 1, skipped: 1, failed: 0 });
      expect(judgments.written[0]).toMatchObject([
        { TraceId: "t1", Status: "judged" },
        { TraceId: "t2", Status: "skipped", Error: "classifier_key_invalid" },
      ]);
    });
  });
});

describe("given LangWatch's own decision model whose key is refused for every row", () => {
  describe("when the page is judged", () => {
    /** @scenario "A run page refused for LangWatch's own key is recorded, not blamed on the customer" */
    it("records the rows as skips rather than failing the run", async () => {
      const { service, judgments } = await judging({
        ...TWO_ROWS,
        answer: async () => KEY_REFUSED,
        isOwnDecisionModel: false,
      });

      const outcome = await service.judgePage(INPUT);

      expect(outcome).toMatchObject({ rows: 2, skipped: 2, failed: 0 });
      expect(judgments.written).toHaveLength(1);
    });
  });
});

describe("given an own decision model that was not found for every row", () => {
  describe("when the page is judged", () => {
    /** @scenario "A run whose own decision model was not found for every row fails" */
    it("throws the model not found and writes nothing", async () => {
      const { service, judgments } = await judging({
        ...TWO_ROWS,
        answer: async () => instantEvalSkipped("classifier_not_configured"),
      });

      const page = service.judgePage(INPUT);

      await expect(page).rejects.toThrow(InstantEvalDecisionModelNotFoundError);
      await expect(page).rejects.toMatchObject({
        code: "instant_eval_decision_model_not_found",
        fault: "customer",
      });
      expect(judgments.written).toEqual([]);
    });
  });
});

describe("given a page where one trace was recalled and the own model was not found for the rest", () => {
  describe("when the page is judged", () => {
    /** @scenario "A run whose own decision model was not found for every row fails" */
    it("writes the recalled verdict instead of failing the run", async () => {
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
      const keptQuestion = {
        ...QUESTION,
        judgedText: { function: "llm_readable_trace", keyKind: "trace" as const },
      };
      const rows = [
        { TraceId: "t1", OccurredAt: "2026-09-18 09:00:00.000", annoyed: "the first" },
        { TraceId: "t2", OccurredAt: "2026-09-18 09:00:00.000", annoyed: "the second" },
      ];
      const earlier = await judging({
        keyPage: { keys: [rowKey("t1")], hasMore: false },
        rows: rows.slice(0, 1),
        results,
        questions: [keptQuestion],
      });
      await earlier.service.judgePage(INPUT);
      const { service, judgments } = await judging({
        keyPage: { keys: [rowKey("t1"), rowKey("t2")], hasMore: false },
        rows,
        answer: async () => instantEvalSkipped("classifier_not_configured"),
        results,
        questions: [keptQuestion],
      });

      await service.judgePage(INPUT);

      expect(judgments.written[0]).toMatchObject([
        { TraceId: "t1", Status: "judged", Probability: 0.9 },
        { TraceId: "t2" },
      ]);
    });
  });
});

describe("given an own decision model that is unavailable by a setting, not missing at its provider", () => {
  describe("when the page is judged and every row skips as not configured", () => {
    /** @scenario "A run whose own decision model was not found for every row fails" */
    it("keeps the skips instead of naming a model the provider did not find", async () => {
      const { service, judgments } = await judging({
        ...TWO_ROWS,
        answer: async () => instantEvalSkipped("classifier_not_configured"),
        isReachableOwnDecisionModel: false,
      });

      await service.judgePage(INPUT);

      expect(judgments.written).toHaveLength(1);
    });
  });
});

describe("given a deployment with no classifier for every row", () => {
  describe("when the page is judged", () => {
    /** @scenario "A run page with only some rows refused for the key, or skipped for another reason, is recorded" */
    /** @scenario "A run whose own decision model was not found for every row fails" */
    it("records the rows as skips rather than failing the run", async () => {
      const { service, judgments } = await judging({
        ...TWO_ROWS,
        answer: async () => instantEvalSkipped("classifier_not_configured"),
        isOwnDecisionModel: false,
      });

      const outcome = await service.judgePage(INPUT);

      expect(outcome).toMatchObject({ rows: 2, skipped: 2, failed: 0 });
      expect(judgments.written).toHaveLength(1);
    });
  });
});

describe("given a judge that loses more than half the page", () => {
  describe("when the page is judged", () => {
    /** @scenario "A page that mostly failed is thrown so the queue delivers it again" */
    it("throws rather than recording a mostly empty page", async () => {
      const { service, judgments } = await judging({
        keyPage: { keys: [rowKey("t1"), rowKey("t2"), rowKey("t3")], hasMore: false },
        rows: [
          { TraceId: "t1", annoyed: "one" },
          { TraceId: "t2", annoyed: "two" },
          { TraceId: "t3", annoyed: "three" },
        ],
        answer: async ({ index }) => {
          if (index === 0) return judged(0.9);

          throw new Error("the judge is down");
        },
      });

      await expect(service.judgePage(INPUT)).rejects.toThrow(/lost \d+% of its judgements/);
      expect(judgments.written).toEqual([]);
    });

    /** @scenario "A routed page that was judged and then failed bills what it spent beside the run" */
    it("bills the judgements it paid for beside the run", async () => {
      const { service, beside } = await judging({
        keyPage: { keys: [rowKey("t1"), rowKey("t2"), rowKey("t3")], hasMore: false },
        rows: ["t1", "t2", "t3"].map((TraceId) => ({ TraceId, annoyed: `text of ${TraceId}` })),
        answer: async ({ index }) => {
          if (index === 0) return { ...judged(0.9), costNanoUsd: 5_000 };

          throw new Error("the judge is down");
        },
      });

      await expect(service.judgePage(INPUT)).rejects.toThrow(/lost \d+% of its judgements/);
      expect(beside).toEqual([
        {
          projectId: PROJECT_ID,
          runId: RUN_ID,
          spent: expect.objectContaining({ inputTokens: 100, costNanoUsd: 5_000 }),
        },
      ]);
    });

    /** @scenario "A routed page that was judged and then failed bills what it spent beside the run" */
    it("bills what was paid when the judging itself threw", async () => {
      const { service, beside } = await judging({
        keyPage: { keys: [rowKey("t1")], hasMore: false },
        rows: [{ TraceId: "t1", annoyed: "one" }],
        answer: async () => {
          throw new InstantEvalJudgeStoppedError({
            inputTokens: 40,
            costNanoUsd: 900,
            cause: new Error("the provider went away"),
          });
        },
      });

      await expect(service.judgePage(INPUT)).rejects.toThrow(/stopped by its caller/);

      expect(beside.map(({ spent }) => spent.costNanoUsd)).toEqual([900]);
    });

    /** @scenario "A send given up on while judging a run or a query is billed beside it" */
    it("bills a send given up on beside the run once its usage is known", async () => {
      const spent = { inputTokens: 40, outputTokens: 2, costNanoUsd: 900 };
      const { service, beside } = await judging({
        keyPage: { keys: [rowKey("t1")], hasMore: false },
        rows: [{ TraceId: "t1", annoyed: "one" }],
        answer: async ({ request }) => {
          request.onLateSpend?.(spent);
          return judged(0.9);
        },
      });

      await service.judgePage(INPUT);

      expect(beside).toEqual([{ projectId: PROJECT_ID, runId: RUN_ID, spent }]);
    });
  });
});

describe("given a judge that answers nothing at all", () => {
  describe("when the page is judged", () => {
    it("refuses the page rather than writing one of nulls", async () => {
      const { service, judgments } = await judging({
        keyPage: { keys: [rowKey("t1")], hasMore: false },
        rows: [{ TraceId: "t1", annoyed: "one" }],
        answer: async () => {
          throw new Error("the judge is down");
        },
      });

      await expect(service.judgePage(INPUT)).rejects.toThrow(InstantEvalClassifierUnavailableError);
      expect(judgments.written).toEqual([]);
    });
  });
});

/** A handled reason the hosted judge fails with when LangWatch is not reached. */
class UnreachableError extends HandledError {
  constructor() {
    super("connect_unreachable", "LangWatch-hosted services were not reached", {
      httpStatus: 503,
      fault: "customer",
    });
  }
}

describe("given a judge that fails every row with the same handled reason", () => {
  describe("when the page is judged", () => {
    /** @scenario "A page the judge could not answer at all fails with the judge's own reason" */
    it("throws that reason so the failed run carries its code", async () => {
      const { service, judgments } = await judging({
        keyPage: { keys: [rowKey("t1"), rowKey("t2")], hasMore: false },
        rows: [
          { TraceId: "t1", annoyed: "one" },
          { TraceId: "t2", annoyed: "two" },
        ],
        answer: async () => {
          throw new UnreachableError();
        },
      });

      await expect(service.judgePage(INPUT)).rejects.toMatchObject({ code: "connect_unreachable" });
      expect(judgments.written).toEqual([]);
    });
  });
});

describe("given a judge that fails every row for different reasons", () => {
  describe("when the page is judged", () => {
    /** @scenario "A page the judge could not answer for mixed reasons fails as the judge being unavailable" */
    it("throws the judge being unavailable", async () => {
      const { service } = await judging({
        keyPage: { keys: [rowKey("t1"), rowKey("t2")], hasMore: false },
        rows: [
          { TraceId: "t1", annoyed: "one" },
          { TraceId: "t2", annoyed: "two" },
        ],
        answer: async ({ index }) => {
          if (index === 0) {
            throw new UnreachableError();
          }
          throw new Error("the judge is down");
        },
      });

      await expect(service.judgePage(INPUT)).rejects.toThrow(InstantEvalClassifierUnavailableError);
    });
  });
});

describe("given a run whose organization has spent its allowance", () => {
  describe("when the next page comes up", () => {
    it("refuses before reading anything, so a stopped run is never reported complete", async () => {
      const { service, judge, texts } = await judging({
        keyPage: { keys: [rowKey("t1")], hasMore: true },
        rows: [{ TraceId: "t1", annoyed: "one" }],
        assertWithinBudget: async () => {
          throw new InstantEvalFreeBudgetExhaustedError({ spentUsd: 2, budgetUsd: 1 });
        },
      });

      await expect(service.judgePage(INPUT)).rejects.toThrow(InstantEvalFreeBudgetExhaustedError);
      expect(texts.asked).toEqual([]);
      expect(judge.requests).toEqual([]);
    });
  });
});

describe("given a run whose spend so far reaches a gateway budget set to block", () => {
  describe("when the next page comes up", () => {
    /** @scenario "A run under way stops between pages once its spend reaches a blocking budget" */
    it("refuses before reading anything, projecting the run's own spend", async () => {
      const checked: number[] = [];
      const { service, judge, texts } = await judging({
        keyPage: { keys: [rowKey("t1")], hasMore: true },
        rows: [{ TraceId: "t1", annoyed: "one" }],
        runCostUsd: 0.002,
        assertWithinGatewayBudget: async ({ inFlightUsd }) => {
          checked.push(inFlightUsd ?? 0);
          throw new InstantEvalGatewayBudgetExceededError({
            budgetId: "budget-1",
            scope: "project",
            window: "month",
            limitUsd: 5,
            spentUsd: 5,
          });
        },
      });

      await expect(service.judgePage(INPUT)).rejects.toThrow(InstantEvalGatewayBudgetExceededError);
      // $0.002 of routed cost at the 1.3 markup, the same figure the free budget is asked with.
      expect(checked).toEqual([0.0026]);
      expect(texts.asked).toEqual([]);
      expect(judge.requests).toEqual([]);
    });
  });
});

describe("given a routed run whose cost so far came with no input tokens", () => {
  describe("when the next page checks the budget", () => {
    /** @scenario "A routed cost with no input tokens is still billed" */
    it("counts that cost at the markup, never as nothing spent", async () => {
      const checked: number[] = [];
      const { service } = await judging({
        keyPage: { keys: [], hasMore: false },
        rows: [],
        runCostUsd: 0.002,
        assertWithinBudget: async ({ inFlightUsd }) => {
          checked.push(inFlightUsd ?? 0);
          return undefined;
        },
      });

      await service.judgePage(INPUT);

      // $0.002 of routed cost at the 1.3 markup.
      expect(checked).toEqual([0.0026]);
    });
  });
});

describe("given a run with a failed attempt already billed beside it", () => {
  describe("when the next page checks the budget", () => {
    /** @scenario "What is billed beside a run is added to the run's price" */
    it("leaves out what its own spend row already counts", async () => {
      const checked: number[] = [];
      const { service } = await judging({
        keyPage: { keys: [], hasMore: false },
        rows: [],
        runCostUsd: 0.003,
        runPriceUsd: 0.0013,
        assertWithinBudget: async ({ inFlightUsd }) => {
          checked.push(inFlightUsd ?? 0);
          return undefined;
        },
      });

      await service.judgePage(INPUT);

      // Of 0.003 USD, 0.001 was billed beside it: 0.002 at the 1.3 markup is left to count.
      expect(checked[0]).toBeCloseTo(0.0026, 12);
    });
  });
});

describe("given a run cancelled before the page started", () => {
  describe("when the page comes up", () => {
    it("judges nothing and reports no next page", async () => {
      const { service, judge, cancellation } = await judging({
        keyPage: { keys: [rowKey("t1")], hasMore: true },
        rows: [{ TraceId: "t1", annoyed: "one" }],
      });
      await cancellation.request();

      const outcome = await service.judgePage(INPUT);

      expect(outcome).toMatchObject({ rows: 0, requests: 0, hasNextPage: false, cursor: null });
      expect(judge.requests).toEqual([]);
    });
  });
});

describe("given a run whose row stopped moving past the stall bound", () => {
  describe("when one of its held-back pages comes up", () => {
    /** @scenario "A page of a run that already reads as stalled judges nothing" */
    it("makes no judge call and reports an empty page", async () => {
      const { service, judge } = await judging({
        keyPage: { keys: [rowKey("t1")], hasMore: true },
        rows: [{ TraceId: "t1", annoyed: "one" }],
        now: () => AT.add({ minutes: 20 }).epochMilliseconds,
      });

      const outcome = await service.judgePage(INPUT);

      expect(outcome).toMatchObject({ rows: 0, requests: 0, stalled: true });
      expect(judge.requests).toEqual([]);
    });
  });
});

describe("given a page intent whose lease has less than the margin left", () => {
  describe("when the page is judged", () => {
    /** @scenario "A page with no lease left is not started" */
    it("throws without reading or judging, so a fresh lease delivers it again", async () => {
      const { service, judge, texts } = await judging({
        keyPage: { keys: [rowKey("t1")], hasMore: true },
        rows: [{ TraceId: "t1", annoyed: "one" }],
      });

      await expect(
        service.judgePage({ ...INPUT, deadlineAt: AT.epochMilliseconds + 1_000 }),
      ).rejects.toThrow(/no lease left/);
      expect(judge.requests).toEqual([]);
      expect(texts.asked).toEqual([]);
    });
  });
});

describe("given a page cancelled while it was judging", () => {
  describe("when it is written", () => {
    /** @scenario "A page cancelled part way ends the run where it got to" */
    it("keeps what answered, names the stop on the rest, and reports no next page", async () => {
      vi.useFakeTimers();
      const cancellation = new ScriptedCancellation();
      try {
        const scripted = await judging({
          cancellation,
          keyPage: { keys: [rowKey("t1"), rowKey("t2"), rowKey("t3")], hasMore: true },
          rows: [
            { TraceId: "t1", annoyed: "one" },
            { TraceId: "t2", annoyed: "two" },
            { TraceId: "t3", annoyed: "three" },
          ],
          concurrency: 1,
          answer: async ({ index, signal }) => {
            if (index === 0) return judged(0.9);
            await cancellation.request();
            // The watch polls on its own interval; the page sees the stop only
            // once that interval has come round.
            await vi.advanceTimersByTimeAsync(2_000);
            if (signal?.aborted) throw new DOMException("stopped", "AbortError");

            return judged(0.1);
          },
        });

        const outcome = await scripted.service.judgePage(INPUT);

        expect(scripted.judgments.written[0]).toMatchObject([
          { TraceId: "t1", Status: "judged", Probability: 0.9 },
        ]);
        expect(outcome).toMatchObject({ rows: 1, cursor: "t1", hasNextPage: false });
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe("given a page cancelled after every answered row was refused for the key", () => {
  describe("when it is written", () => {
    /** @scenario "A page cancelled part way ends the run where it got to" */
    it("cuts the page at the stop instead of failing the run", async () => {
      vi.useFakeTimers();
      const cancellation = new ScriptedCancellation();
      try {
        const scripted = await judging({
          cancellation,
          ...TWO_ROWS,
          concurrency: 1,
          answer: async ({ index, signal }) => {
            if (index === 0) return KEY_REFUSED;
            await cancellation.request();
            await vi.advanceTimersByTimeAsync(2_000);
            if (signal?.aborted) throw new DOMException("stopped", "AbortError");

            return KEY_REFUSED;
          },
        });

        const outcome = await scripted.service.judgePage(INPUT);

        expect(outcome).toMatchObject({ rows: 1, skipped: 1, cursor: "t1", hasNextPage: false });
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe("given a page intent leased for a while", () => {
  /** A lease that leaves the page this many milliseconds to judge in. */
  const leasedFor = (ms: number) =>
    AT.epochMilliseconds + INSTANT_EVAL_PAGE_SETTLE_MS + INSTANT_EVAL_CANCEL_POLL_MS + ms;
  const untilStopped = (signal: AbortSignal | undefined) =>
    new Promise<InstantEvalJudgement>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError")));
    });
  const threeRows = {
    keyPage: { keys: [rowKey("t1"), rowKey("t2"), rowKey("t3")], hasMore: true },
    rows: [
      { TraceId: "t1", annoyed: "one" },
      { TraceId: "t2", annoyed: "two" },
      { TraceId: "t3", annoyed: "three" },
    ],
    concurrency: 1,
  };

  describe("when the lease runs down while the page is judging", () => {
    /** @scenario "A page judges under a deadline inside its lease" */
    it("stops before the lease lapses and reports where to resume", async () => {
      const { service, judgments } = await judging({
        ...threeRows,
        answer: async ({ index, signal }) => (index === 0 ? judged(0.9) : untilStopped(signal)),
      });

      const outcome = await service.judgePage({ ...INPUT, deadlineAt: leasedFor(50) });

      expect(judgments.written[0]).toMatchObject([{ TraceId: "t1", Status: "judged" }]);
      expect(outcome).toMatchObject({ rows: 1, cursor: "t1", hasNextPage: true });
    });
  });

  describe("when the deadline lands before any row answered", () => {
    /** @scenario "A page judges under a deadline inside its lease" */
    it("writes nothing and keeps the cursor where the page started", async () => {
      const { service, judgments } = await judging({
        ...threeRows,
        answer: async ({ signal }) => untilStopped(signal),
      });

      const outcome = await service.judgePage({ ...INPUT, deadlineAt: leasedFor(50) });

      expect(judgments.written.flat()).toEqual([]);
      expect(outcome).toMatchObject({ rows: 0, cursor: null, hasNextPage: true });
    });
  });
});

describe("given judgements that cannot be written", () => {
  describe("when the page is judged", () => {
    it("fails the page, so the redelivery writes them before it is recorded", async () => {
      const { service } = await judging({
        keyPage: { keys: [rowKey("t1")], hasMore: false },
        rows: [{ TraceId: "t1", annoyed: "one" }],
        onInsert: () => {
          throw new Error("the judgements table is unreachable");
        },
      });

      await expect(service.judgePage(INPUT)).rejects.toThrow(/unreachable/);
    });
  });
});

describe("given a page of a routed run", () => {
  const CEILING_NANO_USD = 200_000_000;
  const SPENT_NANO_USD = 50_000_000;
  const routedInput = {
    ...INPUT,
    routed: { ceilingNanoUsd: CEILING_NANO_USD, spentNanoUsd: SPENT_NANO_USD },
  };
  const keyPage = { keys: [rowKey("t1"), rowKey("t2")], hasMore: false };
  const rows = [
    { TraceId: "t1", annoyed: "one" },
    { TraceId: "t2", annoyed: "two" },
  ];
  const routedRead = async () => ({ outcome: "routed", ceilingNanoUsd: 1 }) as const;

  /** @scenario "A routed run's page judges under what is left of its ceiling" */
  it("sends the search route and a ceiling holding what is left of the run's", async () => {
    const askedCoverage: unknown[] = [];
    const { service, judge } = await judging({
      keyPage,
      rows,
      isOwnDecisionModel: false,
      routing: {
        routedSearchCall: async ({ coverage }) => {
          askedCoverage.push(coverage);
          return routedRead();
        },
      },
    });

    await service.judgePage(routedInput);

    // Scores and categories too: the run was created routed, whichever flag allowed it.
    expect(askedCoverage).toEqual(["every_call"]);

    const [request] = judge.requests;
    expect(request?.route).toEqual({ job: "search" });
    const room = CEILING_NANO_USD - SPENT_NANO_USD;
    expect(await request?.costCeiling?.hold(room)).toBe(true);
    request?.costCeiling?.settle({ heldNanoUsd: room, costNanoUsd: 0 });
    expect(await request?.costCeiling?.hold(room + 1)).toBe(false);
  });

  /** @scenario "A run that is not routed is created exactly as before" */
  it("sends no route and no ceiling for an intent that carries none", async () => {
    const { service, judge } = await judging({ keyPage, rows, isOwnDecisionModel: false });

    await service.judgePage(INPUT);

    expect(judge.requests).toHaveLength(2);
    for (const request of judge.requests) {
      expect(request).not.toHaveProperty("route");
      expect(request).not.toHaveProperty("costCeiling");
    }
  });

  /** @scenario "A run created unrouted is held to its shown price once no hosted classifier is left" */
  it("sends the route under what the page's tokens cost at the published rate", async () => {
    const onlyAnswer = async () =>
      ({ outcome: "routed", ceilingNanoUsd: 1, isOnlyAnswer: true }) as const;
    const { service, judge } = await judging({
      keyPage,
      rows,
      isOwnDecisionModel: false,
      routing: { routedSearchCall: onlyAnswer },
    });
    const own = await judging({
      keyPage,
      rows,
      isOwnDecisionModel: true,
      routing: { routedSearchCall: onlyAnswer },
    });

    await service.judgePage(INPUT);
    await own.service.judgePage(INPUT);

    const inputTokens = judge.requests
      .map(({ text, questions }) =>
        estimateInstantEvalRequestTokens({ text, questions, limits: judge.limits }),
      )
      .reduce((sum, tokens) => sum + tokens, 0);
    const shownNanoUsd = Math.round(instantEvalCostUsd({ inputTokens }) * NANO_USD_PER_USD);
    const [request] = judge.requests;
    expect(request?.route).toEqual({ job: "search" });
    expect(await request?.costCeiling?.hold(shownNanoUsd)).toBe(true);
    request?.costCeiling?.settle({ heldNanoUsd: shownNanoUsd, costNanoUsd: 0 });
    expect(await request?.costCeiling?.hold(shownNanoUsd + 1)).toBe(false);
    expect(own.judge.requests.every((sent) => !("costCeiling" in sent))).toBe(true);
  });

  /** @scenario "A routed run on an own model or a table that no longer routes judges unrouted" */
  it("sends no route once the project is on an own model or the leaf no longer routes", async () => {
    const own = await judging({
      keyPage,
      rows,
      isOwnDecisionModel: true,
      routing: { routedSearchCall: routedRead },
    });
    await own.service.judgePage(routedInput);
    const gone = await judging({
      keyPage,
      rows,
      isOwnDecisionModel: false,
      routing: { routedSearchCall: async () => ({ outcome: "unrouted" }) },
    });
    await gone.service.judgePage(routedInput);
    for (const { judge } of [own, gone]) {
      expect(judge.requests).toHaveLength(2);
      expect(judge.requests.every((request) => !("route" in request))).toBe(true);
    }
  });

  /** @scenario "A routed run on an own model or a table that no longer routes judges unrouted" */
  it("throws, so the page retries, when a routing read fails", async () => {
    const { service, judge } = await judging({
      keyPage,
      rows,
      isOwnDecisionModel: false,
      routing: {
        routedSearchCall: async () => {
          throw new Error("leaf down");
        },
      },
    });

    await expect(service.judgePage(routedInput)).rejects.toThrow(/leaf down/);
    expect(judge.requests).toHaveLength(0);
  });

  /** @scenario "A routed run on an own model or a table that no longer routes judges unrouted" */
  it("skips rows at the ceiling on an unrouted fallback page once nothing is left", async () => {
    const { service, judge, judgments } = await judging({
      keyPage,
      rows,
      isOwnDecisionModel: true,
    });

    const outcome = await service.judgePage({
      ...routedInput,
      routed: { ceilingNanoUsd: CEILING_NANO_USD, spentNanoUsd: CEILING_NANO_USD },
    });

    expect(judge.requests).toHaveLength(0);
    expect(outcome).toMatchObject({ failed: 0, skipped: 2 });
    expect(judgments.written[0]?.[0]).toMatchObject({ Error: "query_cost_ceiling" });
  });

  /** @scenario "A routed run on an own model or a table that no longer routes judges unrouted" */
  it("holds a real worst case on a fallback page, so the spend stays within the ceiling", async () => {
    const REMAINING_NANO_USD = 60_000;
    const { service, judge } = await judging({
      keyPage,
      rows,
      isOwnDecisionModel: true,
      // Billed tokens include the request overhead the old estimate left out.
      answer: async () => judged(0.9, 1_000),
    });

    const outcome = await service.judgePage({
      ...routedInput,
      routed: { ceilingNanoUsd: REMAINING_NANO_USD, spentNanoUsd: 0 },
    });

    expect(judge.requests).toHaveLength(1);
    expect(outcome).toMatchObject({ skipped: 1 });
    const billedNanoUsd = Math.ceil(
      instantEvalCostUsd({ inputTokens: outcome.inputTokens, pricing: INSTANT_EVAL_PRICING }) *
        NANO_USD_PER_USD,
    );
    expect(billedNanoUsd).toBeGreaterThan(0);
    expect(billedNanoUsd).toBeLessThanOrEqual(REMAINING_NANO_USD);
  });

  /** @scenario "A fallback page holds a long text at the size the classifier cuts it to" */
  it("judges a long text whose cut size fits what is left, though its full size would not", async () => {
    const text = "x".repeat(128_000);
    const left = 4_300_000;
    const { service, judge } = await judging({
      keyPage: { keys: [rowKey("t1")], hasMore: false },
      rows: [{ TraceId: "t1", annoyed: text }],
      isOwnDecisionModel: true,
    });
    const fullNanoUsd =
      instantEvalCostUsd({ inputTokens: text.length, pricing: INSTANT_EVAL_PRICING }) *
      NANO_USD_PER_USD;

    const outcome = await service.judgePage({
      ...routedInput,
      routed: { ceilingNanoUsd: left, spentNanoUsd: 0 },
    });

    expect(fullNanoUsd).toBeGreaterThan(left);
    expect(judge.requests).toHaveLength(1);
    expect(outcome).toMatchObject({ skipped: 0, failed: 0 });
  });

  /** @scenario "A routed run's budget check is its exact spend at the markup" */
  it("checks both budgets with the run's spend at the markup, not its tokens priced again", async () => {
    const free: number[] = [];
    const gateway: number[] = [];
    const { service } = await judging({
      keyPage: { keys: [], hasMore: false },
      rows: [],
      isOwnDecisionModel: false,
      runCostUsd: 0.5,
      routing: { routedSearchCall: routedRead },
      assertWithinBudget: async ({ inFlightUsd }) => {
        free.push(inFlightUsd ?? 0);
        return undefined;
      },
      assertWithinGatewayBudget: async ({ inFlightUsd }) => {
        gateway.push(inFlightUsd ?? 0);
        return undefined;
      },
    });

    await service.judgePage(routedInput);

    // 0.11 + 0.042 per million would pass its own 0.15 ceiling; the exact figure never does.
    expect(free).toEqual([0.065]);
    expect(gateway).toEqual([0.065]);
  });

  /** @scenario "A routed run with no room left skips its rows at the ceiling, not as failures" */
  it("skips rows as the query cost ceiling when none is left, and finishes the page", async () => {
    const { service, judgments } = await judging({
      keyPage,
      rows,
      isOwnDecisionModel: false,
      routing: { routedSearchCall: routedRead },
      answer: async ({ request }) => {
        const isHeld = await request.costCeiling?.hold(1_000_000);
        return isHeld ? judged(0.9) : instantEvalSkipped("query_cost_ceiling");
      },
    });

    const outcome = await service.judgePage({
      ...routedInput,
      routed: { ceilingNanoUsd: CEILING_NANO_USD, spentNanoUsd: CEILING_NANO_USD },
    });

    expect(outcome).toMatchObject({ rows: 2, failed: 0, skipped: 2, requests: 2 });
    expect(judgments.written[0]?.every((record) => record.Status === "skipped")).toBe(true);
    expect(judgments.written[0]?.[0]).toMatchObject({ Error: "query_cost_ceiling" });
  });
});

describe("given a whole routed run driven page by page against its ceiling", () => {
  const CEILING_NANO_USD = 200_000_000;
  const WORST_NANO_USD = 60_000_000;
  const PAID_NANO_USD = 50_000_000;
  const HOLD_NANO_USD = Math.ceil(CEILING_NANO_USD * 1.3);
  const keys = Array.from({ length: 12 }, (_, at) => rowKey(`t${at}`));
  const rows = keys.map((key) => ({ TraceId: key.traceId, annoyed: `text of ${key.traceId}` }));
  const routedRead = async () => ({ outcome: "routed", ceilingNanoUsd: 1 }) as const;
  /** A leg that holds its worst case on the ceiling it was given, then bills what it paid. */
  const payingAnswer: Answer = async ({ request }) => {
    const isHeld = await request.costCeiling?.hold(WORST_NANO_USD);
    if (!isHeld) return instantEvalSkipped("query_cost_ceiling");
    request.costCeiling?.settle({ heldNanoUsd: WORST_NANO_USD, costNanoUsd: PAID_NANO_USD });
    return { ...judged(0.9), costNanoUsd: PAID_NANO_USD };
  };

  async function drive({
    onInsert,
    routedRead: routedSearchCall = routedRead,
    pageAttempts,
  }: {
    onInsert?: () => void;
    routedRead?: InstantEvalJudgeApi["routedSearchCall"];
    pageAttempts?: InstantEvalPageAttemptsRepository;
  } = {}) {
    const { service, judge, beside } = await judging({
      keySource: new PagedKeys(keys),
      rows,
      isOwnDecisionModel: false,
      routing: { routedSearchCall },
      answer: payingAnswer,
      concurrency: 1,
      ...(onInsert ? { onInsert } : {}),
      ...(pageAttempts ? { pageAttempts } : {}),
    });
    const besideNanoUsd = () =>
      beside.reduce((sum, { spent }) => sum + (spent.costNanoUsd ?? 0), 0);
    return { service, judge, besideNanoUsd };
  }

  /** @scenario "A routed run never charges more than its hold, whatever the judge would spend" */
  it("bills at most the ceiling over every page, so never more than the hold, and skips the rest", async () => {
    const { service, judge } = await drive();
    let spentNanoUsd = 0;
    let after: { traceId: string | null; spanId: string | null } = { traceId: null, spanId: null };
    let skipped = 0;
    let isLastPage = false;
    for (let page = 0; page < 6; page += 1) {
      const outcome = await service.judgePage({
        ...INPUT,
        page,
        pageSize: 2,
        afterTraceId: after.traceId,
        afterSpanId: after.spanId,
        routed: { ceilingNanoUsd: CEILING_NANO_USD, spentNanoUsd },
      });
      spentNanoUsd += outcome.costNanoUsd;
      skipped += outcome.skipped;
      isLastPage = !outcome.hasNextPage;
      if (isLastPage) break;
      after = { traceId: outcome.cursor, spanId: outcome.cursorSpanId };
    }

    expect(isLastPage).toBe(true);
    expect(judge.requests.map(({ text }) => text)).toEqual(rows.map(({ annoyed }) => annoyed));
    expect(spentNanoUsd).toBeGreaterThan(0);
    expect(spentNanoUsd).toBeLessThanOrEqual(CEILING_NANO_USD);
    expect(Math.ceil(spentNanoUsd * 1.3)).toBeLessThanOrEqual(HOLD_NANO_USD);
    expect(skipped).toBeGreaterThan(0);
    expect(judge.requests.every((request) => request.route?.job === "search")).toBe(true);
  });

  /** @scenario "A send with no usage back uses up the run's ceiling on every later page" */
  it("sends nothing on page two that the ceiling used up on page one has no room for", async () => {
    const ceilingNanoUsd = 2 * WORST_NANO_USD - 1;
    const sent: string[] = [];
    const { service } = await judging({
      keySource: new PagedKeys(keys.slice(0, 2)),
      rows,
      isOwnDecisionModel: false,
      routing: { routedSearchCall: routedRead },
      // The escalation went out and timed out: its whole hold is used up and nothing is billed.
      answer: async ({ request }) => {
        if (!(await request.costCeiling?.hold(WORST_NANO_USD))) {
          return instantEvalSkipped("query_cost_ceiling");
        }
        sent.push(request.text);
        request.costCeiling?.settle({ heldNanoUsd: WORST_NANO_USD, costNanoUsd: WORST_NANO_USD });
        return { ...judged(0.9), costNanoUsd: 0 };
      },
    });
    const { ctx, emitted } = context();
    const first = { ...INPUT, page: 1, pageSize: 1, keyColumns: [] };
    const routed = { ceilingNanoUsd, spentNanoUsd: 0 };

    const outcome = await service.judgePage({ ...first, routed });
    const recorded = instantEvalPageJudgedEventDataSchema.parse({
      ...outcome,
      runId: RUN_ID,
      page: 1,
    });
    handleInstantEvalPageJudged(
      { ...running, page: 0, pageSize: 1, remaining: 2, routedCeilingNanoUsd: ceilingNanoUsd },
      instantEvalProcessEventViewSchema.parse(recorded),
      ctx,
    );
    const next = instantEvalJudgePageIntentSchema.parse(emitted[0]?.payload);
    const second = await service.judgePage({ ...next, projectId: PROJECT_ID, deadlineAt: null });

    expect(outcome).toMatchObject({ costNanoUsd: 0, unbilledNanoUsd: expect.any(Number) });
    expect(next.page).toBe(2);
    expect(sent).toEqual(["text of t0"]);
    expect(second).toMatchObject({ skipped: 1, costNanoUsd: 0 });
  });

  /** @scenario "A send with no usage back uses up the run's ceiling on every later page" */
  it("reports nothing used up when every send was billed what it cost", async () => {
    const { service } = await drive();

    const outcome = await service.judgePage({
      ...INPUT,
      pageSize: 2,
      routed: { ceilingNanoUsd: CEILING_NANO_USD, spentNanoUsd: 0 },
    });

    expect(outcome.costNanoUsd).toBe(2 * PAID_NANO_USD);
    expect(outcome).not.toHaveProperty("unbilledNanoUsd");
  });

  /** @scenario "A routed run never charges more than its hold, whatever the judge would spend" */
  it("bills a late page under the ceiling it was given, so the run and the page stay within it", async () => {
    const { service } = await drive();
    const runSpent = CEILING_NANO_USD - 70_000_000;

    const late = await service.judgePage({
      ...INPUT,
      pageSize: 4,
      routed: { ceilingNanoUsd: CEILING_NANO_USD, spentNanoUsd: runSpent },
    });

    expect(runSpent + late.costNanoUsd).toBeLessThanOrEqual(CEILING_NANO_USD);
    expect(late.skipped).toBeGreaterThan(0);
  });

  /** @scenario "A routed page retried after a failure bills once" */
  it("returns a cost only for the attempt that completed, so a retried page bills once", async () => {
    let attempts = 0;
    const { service } = await drive({
      onInsert: () => {
        attempts += 1;
        if (attempts === 1) throw new Error("the judgements table is unreachable");
      },
    });
    const input = {
      ...INPUT,
      pageSize: 2,
      routed: { ceilingNanoUsd: 2 * CEILING_NANO_USD, spentNanoUsd: 0 },
    };

    await expect(service.judgePage(input)).rejects.toThrow(/unreachable/);
    const retried = await service.judgePage(input);

    expect(retried.costNanoUsd).toBe(2 * PAID_NANO_USD);
  });

  /** Fails the writes of the first `count` attempts, so each was judged and paid for in vain. */
  function failingWrites(count: number) {
    let attempts = 0;
    return () => {
      attempts += 1;
      if (attempts <= count) throw new Error("the judgements table is unreachable");
    };
  }

  /** @scenario "Failed attempts at a routed page count on the run's ceiling" */
  it("judges a page again under what its failed attempts left, on it and on every later page", async () => {
    const { service, besideNanoUsd } = await drive({ onInsert: failingWrites(2) });
    const input = {
      ...INPUT,
      pageSize: 2,
      routed: { ceilingNanoUsd: CEILING_NANO_USD, spentNanoUsd: 0 },
    };

    await expect(service.judgePage(input)).rejects.toThrow(/unreachable/);
    await expect(service.judgePage(input)).rejects.toThrow(/unreachable/);
    const third = await service.judgePage(input);
    const next = await service.judgePage({
      ...input,
      page: INPUT.page + 1,
      afterTraceId: third.cursor,
      afterSpanId: third.cursorSpanId,
      routed: { ceilingNanoUsd: CEILING_NANO_USD, spentNanoUsd: third.costNanoUsd },
    });

    expect(besideNanoUsd()).toBeGreaterThan(0);
    expect(besideNanoUsd() + third.costNanoUsd + next.costNanoUsd).toBeLessThanOrEqual(
      CEILING_NANO_USD,
    );
    expect(third).toMatchObject({ costNanoUsd: 0, skipped: 2 });
    expect(next).toMatchObject({ costNanoUsd: 0, skipped: 2 });
  });

  /** @scenario "A failed attempt is kept on the ceiling before it is billed" */
  it("keeps a failed attempt on the ceiling before its charge is written", async () => {
    const billedWhenKept: number[] = [];
    const pageAttempts: InstantEvalPageAttemptsRepository = {
      add: async () => void billedWhenKept.push(besideNanoUsd()),
      findByRun: async () => [],
    };
    const { service, besideNanoUsd } = await drive({ onInsert: failingWrites(1), pageAttempts });

    const routed = { ceilingNanoUsd: CEILING_NANO_USD, spentNanoUsd: 0 };
    await expect(service.judgePage({ ...INPUT, pageSize: 2, routed })).rejects.toThrow(
      /unreachable/,
    );

    expect(billedWhenKept).toEqual([0]);
    expect(besideNanoUsd()).toBe(2 * PAID_NANO_USD);
  });

  /** @scenario "Failed attempts at a page held to its shown price count on that page alone" */
  it("holds an unrouted page's attempts to its shown price together, and no other page", async () => {
    const spent: { runId: string; page: number; usedNanoUsd: number }[] = [];
    const pageAttempts: InstantEvalPageAttemptsRepository = {
      add: async (attempt) => void spent.push(attempt),
      findByRun: async () => [{ page: INPUT.page + 1, usedNanoUsd: 10 * CEILING_NANO_USD }],
    };
    const asked = await judging({
      keySource: new PagedKeys(keys),
      rows,
      isOwnDecisionModel: false,
      routing: {
        routedSearchCall: async () =>
          ({ outcome: "routed", ceilingNanoUsd: 1, isOnlyAnswer: true }) as const,
      },
      pageAttempts,
    });

    await asked.service.judgePage({ ...INPUT, pageSize: 1 });
    await asked.service.judgePage({ ...INPUT, page: INPUT.page + 1, pageSize: 1 });

    const [own, other] = asked.judge.requests;
    expect(await own?.costCeiling?.hold(1)).toBe(true);
    expect(await other?.costCeiling?.hold(1)).toBe(false);
    expect(spent).toEqual([]);
  });

  /** @scenario "A failed page whose spend could not be kept is not judged again" */
  it("refuses the retry when what the attempt spent could not be kept", async () => {
    const pageAttempts: InstantEvalPageAttemptsRepository = {
      add: async () => {
        throw new Error("redis is unreachable");
      },
      findByRun: async () => [],
    };
    const { service, besideNanoUsd } = await drive({ onInsert: failingWrites(1), pageAttempts });

    const failure = service.judgePage({
      ...INPUT,
      pageSize: 2,
      routed: { ceilingNanoUsd: CEILING_NANO_USD, spentNanoUsd: 0 },
    });

    await expect(failure).rejects.toMatchObject({ retryable: false });
    expect(besideNanoUsd()).toBe(2 * PAID_NANO_USD);
  });

  /** @scenario "A routed run keeps the decision it was created with" */
  it("judges every page routed from the intent alone, since a page never reads the flag", async () => {
    const { service, judge } = await drive();

    for (const page of [0, 1]) {
      await service.judgePage({
        ...INPUT,
        page,
        pageSize: 2,
        routed: { ceilingNanoUsd: CEILING_NANO_USD, spentNanoUsd: 0 },
      });
    }

    expect(judge.requests.length).toBeGreaterThan(0);
    expect(judge.requests.every((request) => request.route?.job === "search")).toBe(true);
  });
});

describe("given a text a run kept its verdict for", () => {
  const routedInput = {
    ...INPUT,
    routed: { ceilingNanoUsd: 200_000_000, spentNanoUsd: 0 },
  };
  const keptQuestion = {
    ...QUESTION,
    judgedText: { function: "llm_readable_trace", keyKind: "trace" as const },
  };
  const row = { TraceId: "t1", OccurredAt: "2026-09-18 09:00:00.000", annoyed: "the first" };
  const keyPage = { keys: [rowKey("t1")], hasMore: false };

  function keptResults() {
    return EvalResultsRecallService.create({
      results: MemoryEvalResultsRepository.create(),
      peers: {
        isReleased: async () => true,
        judgeModelOf: async ({ route }) =>
          route ? "langwatch/instant-evals/routed?job=search" : "langwatch/instant-evals",
        retentionDaysOf: async () => 30,
      },
      now: () => AT.epochMilliseconds,
    });
  }
  const run = (results: EvalResultsRecallService, input: typeof INPUT) =>
    judging({
      keyPage,
      rows: [row],
      results,
      questions: [keptQuestion],
      isOwnDecisionModel: false,
      routing: { routedSearchCall: async () => ({ outcome: "routed", ceilingNanoUsd: 1 }) },
    }).then(async (judged) => {
      await judged.service.judgePage(input);
      return judged.judge.requests.length;
    });

  /** @scenario "A routed run never recalls an unrouted verdict, and an unrouted one never a routed" */
  it("judges it again on the route, and again unrouted, never recalling the other's row", async () => {
    const results = keptResults();

    expect(await run(results, INPUT)).toBe(1);
    expect(await run(results, routedInput)).toBe(1);
    expect(await run(results, INPUT)).toBe(0);
    expect(await run(results, routedInput)).toBe(0);
  });
});
