/**
 * What a run would read and what judging it would cost, measured without
 * judging anything. @see modules/instant-eval/specs/instant-eval-api.feature
 */

import type { LangWatchQLPassInput, LangWatchQLQueryResult } from "@langwatch/analytics-contract";
import { InstantEvalEstimateUnavailableError } from "@langwatch/instant-eval-contract";
import {
  estimateJudgedTextTokens,
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  INSTANT_EVAL_PRICING,
  instantEvalQuestionTokens,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it, vi } from "vitest";

import {
  InstantEvalEstimateService,
  type InstantEvalTextSource,
} from "../instant-eval-estimate.service.ts";
import {
  InstantEvalRowSourceService,
  type InstantEvalStatementRunner,
} from "../instant-eval-row-source.service.ts";
import type { AcceptedInstantEvalStatement } from "../instant-eval-statement.service.ts";

type InstantEvalRoutingRead = NonNullable<
  Parameters<typeof InstantEvalEstimateService.create>[0]["routing"]
>;

/** Instant Evals released for every project: the gate a pass states, open. */
const OPEN_GATE = {
  isEnabled: () => Promise.resolve(true),
  isPaymentRequired: () => Promise.resolve(false),
};

const CALLER = { id: "project-1", lwqlKey: "lwql-secret" };
const PROTECTIONS = { catalogue: { permissions: [] } };

const ACCEPTED: AcceptedInstantEvalStatement = {
  sql: "SELECT TraceId, eval(conversation(ConversationId), 'x') AS annoyed FROM analytics.traces",
  parameters: {},
  questions: [
    {
      id: "annoyed",
      function: "eval",
      kind: "boolean",
      reads: "probability",
      question: { id: "annoyed", kind: "boolean", instructions: "annoyed?" },
      threshold: 0.5,
    },
  ],
  plan: [{ column: "annoyed", function: "eval", options: ["annoyed?"] }],
  keyColumns: [],
  columns: [{ name: "TraceId", type: "String" }],
};

/** An Analytics peer answering each wrapper pass by the shape it recognises. */
class ScriptedRunner implements InstantEvalStatementRunner {
  constructor(private readonly total: number) {}

  async executeLangWatchQLPass(input: LangWatchQLPassInput): Promise<LangWatchQLQueryResult> {
    const rows =
      input.pass.kind === "count"
        ? [{ total: this.total }]
        : [...Array(Math.min(this.total, 50)).keys()].map((index) => ({ TraceId: `t${index}` }));

    return {
      columns: [{ name: "TraceId", type: "String" }],
      rows,
      statistics: { elapsedMs: 1, rowsRead: rows.length, bytesRead: 1, rowsReturned: rows.length },
      diagnostics: [],
      followsTimeWindow: true,
      followsGranularity: true,
    };
  }
}

/** The extraction pass, answering one text per sampled trace. */
class ScriptedTexts implements InstantEvalTextSource {
  askedFor: string[] = [];

  constructor(private readonly bytesPerText: number) {}

  async texts(input: { traceIds: readonly string[] }): Promise<readonly Record<string, unknown>[]> {
    this.askedFor = [...input.traceIds];

    return input.traceIds.map(() => ({ annoyed: "x".repeat(this.bytesPerText) }));
  }
}

function harness({
  total,
  bytesPerText = 400,
  limits = INSTANT_EVAL_CLASSIFIER_LIMITS,
  routing = { routedSearchCall: async () => ({ outcome: "unrouted" as const }) },
}: {
  total: number;
  bytesPerText?: number;
  limits?: typeof INSTANT_EVAL_CLASSIFIER_LIMITS;
  routing?: InstantEvalRoutingRead;
}) {
  const textSource = new ScriptedTexts(bytesPerText);
  const estimates = InstantEvalEstimateService.create({
    rowSource: InstantEvalRowSourceService.create({
      analytics: new ScriptedRunner(total),
      access: OPEN_GATE,
    }),
    textSource,
    judge: { limits, pricing: INSTANT_EVAL_PRICING },
    routing,
  });

  return { estimates, textSource };
}

describe("given a statement a run was accepted for", () => {
  describe("when the run is estimated", () => {
    /** @scenario "An estimate counts the rows and prices them without judging any" */
    it("counts the rows and prices one request per row", async () => {
      const { estimates } = harness({ total: 200 });

      const estimate = await estimates.estimateRun({
        caller: CALLER,
        protections: PROTECTIONS,
        accepted: ACCEPTED,
        rowLimit: 10_000,
      });

      expect(estimate.rows).toBe(200);
      expect(estimate.requests).toBe(200);
      expect(estimate.isRowsCapped).toBe(false);
      expect(estimate.avgTokens).toBeGreaterThan(0);
      expect(estimate.totalTokens).toBe(estimate.avgTokens * 200);
      expect(estimate.priceUsd).toBeGreaterThan(estimate.costUsd);
    });

    it("prices every row with the envelope the judge bills on each request", async () => {
      const limits = { ...INSTANT_EVAL_CLASSIFIER_LIMITS, requestOverheadTokens: 250 };
      const { estimates } = harness({ total: 120, bytesPerText: 200, limits });

      const estimate = await estimates.estimateRun({
        caller: CALLER,
        protections: PROTECTIONS,
        accepted: ACCEPTED,
        rowLimit: 10_000,
      });

      expect(estimate.avgTokens).toBe(
        estimateJudgedTextTokens({ text: "x".repeat(200), limits }) +
          instantEvalQuestionTokens(ACCEPTED.questions.map((asked) => asked.question)) +
          250,
      );
      expect(estimate.totalTokens).toBe(estimate.avgTokens * 120);
    });

    /** @scenario "The average token count comes from a sample rather than from every row" */
    it("measures the texts of a sample rather than of the selection", async () => {
      const { estimates, textSource } = harness({ total: 5_000 });

      await estimates.estimateRun({
        caller: CALLER,
        protections: PROTECTIONS,
        accepted: ACCEPTED,
        rowLimit: 10_000,
      });

      expect(textSource.askedFor).toHaveLength(50);
    });

    /** @scenario "An estimate over more rows than the cap reports the cap it was bounded to" */
    it("reports the cap when the selection is larger than the run may judge", async () => {
      const { estimates } = harness({ total: 12_000 });

      const estimate = await estimates.estimateRun({
        caller: CALLER,
        protections: PROTECTIONS,
        accepted: ACCEPTED,
        rowLimit: 10_000,
      });

      expect(estimate.rows).toBe(10_000);
      expect(estimate.isRowsCapped).toBe(true);
    });
  });

  describe("when the statement matches nothing", () => {
    it("prices nothing and reads no text", async () => {
      const { estimates, textSource } = harness({ total: 0 });

      const estimate = await estimates.estimateRun({
        caller: CALLER,
        protections: PROTECTIONS,
        accepted: ACCEPTED,
        rowLimit: 10_000,
      });

      expect(estimate).toMatchObject({ rows: 0, requests: 0, totalTokens: 0, costUsd: 0 });
      expect(textSource.askedFor).toEqual([]);
    });
  });

  describe("when a read behind the estimate fails", () => {
    it("answers that the estimate is unavailable rather than a wrong price", async () => {
      const estimates = InstantEvalEstimateService.create({
        routing: { routedSearchCall: async () => ({ outcome: "unrouted" }) },
        rowSource: InstantEvalRowSourceService.create({
          analytics: {
            executeLangWatchQLPass: () => Promise.reject(new Error("clickhouse is down")),
          },
          access: OPEN_GATE,
        }),
        textSource: new ScriptedTexts(10),
        judge: { limits: INSTANT_EVAL_CLASSIFIER_LIMITS, pricing: INSTANT_EVAL_PRICING },
      });

      await expect(
        estimates.estimateRun({
          caller: CALLER,
          protections: PROTECTIONS,
          accepted: ACCEPTED,
          rowLimit: 10_000,
        }),
      ).rejects.toMatchObject({ code: "instant_eval_estimate_unavailable" });
    });
  });
});

describe("given a routed run's estimate", () => {
  const HEADROOM_NANO_USD = 5_000_000;
  const routed: InstantEvalRoutingRead = {
    routedSearchCall: async () => ({ outcome: "routed", ceilingNanoUsd: HEADROOM_NANO_USD }),
  };
  const estimate = ({ routing = routed, rowLimit = 10_000 } = {}, total = 200) =>
    harness({ total, routing }).estimates.estimateRun({
      caller: CALLER,
      protections: PROTECTIONS,
      accepted: ACCEPTED,
      rowLimit,
      isRouted: true,
    });

  /** @scenario "A routed run's estimate is its ceiling, and its price is the most it can cost" */
  it("prices the run at its ceiling at the markup and says the price is a maximum", async () => {
    const result = await estimate();

    // 200 rows of one question: the judged tokens at 0.15 per million, plus one row's headroom.
    const ceilingNanoUsd = Math.round(result.totalTokens * 0.15 * 1_000) + HEADROOM_NANO_USD;
    expect(result.routedCeilingNanoUsd).toBe(ceilingNanoUsd);
    expect(result.costUsd).toBeCloseTo(ceilingNanoUsd / 1e9, 9);
    expect(result.priceUsd).toBeCloseTo((ceilingNanoUsd / 1e9) * 1.3, 8);
    expect(result.isPriceMaximum).toBe(true);
    expect(result.requests).toBe(200);
    expect(result.totalTokens).toBe(result.avgTokens * 200);
  });

  /** @scenario "A routed run's estimate is its ceiling, and its price is the most it can cost" */
  it("fails loudly when a routed estimate is asked for and the judge leaf read fails", async () => {
    const routing = {
      routedSearchCall: async () => {
        throw new Error("leaf down");
      },
    };
    await expect(
      harness({ total: 200, routing }).estimates.estimateRun({
        caller: CALLER,
        protections: PROTECTIONS,
        accepted: ACCEPTED,
        rowLimit: 10_000,
        isRouted: true,
      }),
    ).rejects.toBeInstanceOf(InstantEvalEstimateUnavailableError);
  });

  /** @scenario "A routed run of one row can hold its first send" */
  it("gives a one-row run room for its own first send through the one-row headroom", async () => {
    const result = await estimate({}, 1);

    expect(result.routedCeilingNanoUsd).toBeGreaterThanOrEqual(HEADROOM_NANO_USD);
  });

  /** @scenario "A routed run's estimate is its ceiling, and its price is the most it can cost" */
  it("counts the text once per question, so more questions raise the maximum", async () => {
    const one = await estimate();
    const second = {
      ...ACCEPTED.questions[0]!,
      id: "rude",
      question: { id: "rude", kind: "boolean", instructions: "rude?" } as const,
    };
    const two = await harness({ total: 200, routing: routed }).estimates.estimateRun({
      caller: CALLER,
      protections: PROTECTIONS,
      accepted: { ...ACCEPTED, questions: [ACCEPTED.questions[0]!, second] },
      rowLimit: 10_000,
      isRouted: true,
    });

    expect(two.routedCeilingNanoUsd).toBeGreaterThan(one.routedCeilingNanoUsd ?? 0);
  });

  /** @scenario "A routed run's estimate is its ceiling, and its price is the most it can cost" */
  it("takes the deployed prices' own rates, asks about every call and says when it is the only price", async () => {
    const routedSearchCall = vi.fn<InstantEvalRoutingRead["routedSearchCall"]>(async () => ({
      outcome: "routed",
      ceilingNanoUsd: HEADROOM_NANO_USD,
      isOnlyAnswer: true,
      runCeiling: { usdPerMillionTokens: 0.2, usdPerMillionQuestions: 130 },
    }));

    const result = await estimate({ routing: { routedSearchCall } });

    const perToken = result.totalTokens * 0.2 * 1_000;
    const perQuestion = 200 * 130 * 1_000;
    expect(result.routedCeilingNanoUsd).toBe(
      Math.round(perToken + perQuestion) + HEADROOM_NANO_USD,
    );
    expect(result.isOnlyRouted).toBe(true);
    expect(routedSearchCall).toHaveBeenCalledWith(
      expect.objectContaining({ coverage: "every_call" }),
    );
  });

  /** @scenario "A routed run on long texts has room for every row an LLM reads in full" */
  it("leaves room for every row of a long-text run an LLM reads in full", async () => {
    const readTokens = 74_500;
    const rates = { usdPerMillionTokens: 0.15, usdPerMillionQuestions: 300 };
    const routedSearchCall: InstantEvalRoutingRead["routedSearchCall"] = async ({ text }) => ({
      outcome: "routed",
      ceilingNanoUsd: HEADROOM_NANO_USD,
      runCeiling: rates,
      ...(text.length > 100_000 ? { judgedTokens: readTokens } : {}),
    });

    const result = await harness({
      total: 1_000,
      bytesPerText: 200_000,
      routing: { routedSearchCall },
    }).estimates.estimateRun({
      caller: CALLER,
      protections: PROTECTIONS,
      accepted: ACCEPTED,
      rowLimit: 10_000,
      isRouted: true,
    });

    // One row on a high-effort LLM: its text at 0.15 USD per million, 500 output tokens at 0.60.
    const rowNanoUsd = (readTokens * 0.15 + 500 * 0.6) * 1_000;
    expect(result.routedCeilingNanoUsd).toBeGreaterThanOrEqual(1_000 * rowNanoUsd);
    // At the classifier's cut the same run had room for under half of its rows.
    expect(result.totalTokens * 0.15 * 1_000 + 1_000 * 300_000).toBeLessThan(500 * rowNanoUsd);
  });

  /** @scenario "A run that is not routed is created exactly as before" */
  it("is the unrouted estimate when the leaf no longer routes, or no row matches", async () => {
    const plain = await harness({ total: 200 }).estimates.estimateRun({
      caller: CALLER,
      protections: PROTECTIONS,
      accepted: ACCEPTED,
      rowLimit: 10_000,
    });
    const unrouted = await estimate({
      routing: { routedSearchCall: async () => ({ outcome: "unrouted" }) },
    });
    const empty = await estimate({}, 0);

    expect(unrouted).toEqual(plain);
    expect(unrouted).not.toHaveProperty("isPriceMaximum");
    expect(empty).not.toHaveProperty("routedCeilingNanoUsd");
  });
});
