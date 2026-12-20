/**
 * @vitest-environment node
 * The evaluator by provider matrix: real judge calls through nlpgo to each provider the environment
 * holds credentials for. Runs only with EVALUATION_PROVIDER_MATRIX=1; results go to MATRIX_OUT.
 */
import { randomUUID } from "node:crypto";

import { startNlpgoSubprocess, type NlpgoSubprocess } from "@langwatch/test-harness/nlpgo";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { MATRIX_PROMPT, MATRIX_TRACES, type MatrixTrace } from "./provider-matrix.fixtures.ts";
import {
  MATRIX_PROJECT_ID,
  MatrixLedger,
  modelsOverFailLimit,
  matrixJudge,
  matrixRowsOf,
  outcomeOf,
  thrownOf,
  type MatrixSample,
} from "./provider-matrix.harness.ts";

type JudgeKind = "pass_fail" | "score" | "category";

/** The built-in evaluator and settings each judge result type is measured with. */
const JUDGE_TYPES: Record<JudgeKind, { evaluatorType: string; settings: Record<string, unknown> }> =
  {
    pass_fail: { evaluatorType: "langevals/llm_boolean", settings: { prompt: MATRIX_PROMPT } },
    score: {
      evaluatorType: "langevals/llm_score",
      settings: {
        prompt: "Score from 0 to 10 how well the output answers the user's question.",
        min: 0,
        max: 10,
      },
    },
    category: {
      evaluatorType: "langevals/llm_category",
      settings: {
        prompt: "Classify how the output answers the user's question.",
        categories: [
          { name: "correct", description: "Fully and correctly answers." },
          { name: "partial", description: "Answers part of it, or vaguely." },
          { name: "wrong", description: "Wrong, evasive or off topic." },
        ],
      },
    },
  };

function listOf(value: string | undefined): string[] {
  return (value ?? "").split(",").filter(Boolean);
}

/** Runs `work` over `items` with at most `width` in flight. */
async function inParallel<T, R>(
  items: readonly T[],
  width: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]!);
      }
    }),
  );
  return results;
}

const env = process.env;
const enabled = env.EVALUATION_PROVIDER_MATRIX === "1";
const CAP_USD = Number(env.MATRIX_CAP_USD ?? "15");
/** What one call reserves against the cap while it is in flight. */
const CALL_ESTIMATE_USD = 0.05;

describe.skipIf(!enabled)("the evaluator by provider matrix", () => {
  let nlpgo: NlpgoSubprocess;
  let ctx: Awaited<ReturnType<typeof matrixJudge>>;
  let ledger: MatrixLedger;
  const { rows, missing } = matrixRowsOf(env);

  beforeAll(async () => {
    ledger = new MatrixLedger(env.MATRIX_OUT, CAP_USD);
    // The engine holds live provider credentials: a fresh secret keeps it to this suite's calls.
    const nlpInternalSecret = randomUUID();
    nlpgo = await startNlpgoSubprocess({
      environment: env,
      env: { LANGWATCH_NLP_INTERNAL_SECRET: nlpInternalSecret },
    });
    ctx = await matrixJudge({ nlpServiceUrl: nlpgo.baseUrl, nlpInternalSecret, rows });
  }, 600_000);
  afterAll(async () => {
    await ctx?.stop();
    await nlpgo?.stop();
    console.log(
      `matrix spend ${ledger.spentUsd.toFixed(4)} USD; missing ${JSON.stringify(missing)}`,
    );
  });

  /** A call the cap left out, recorded so the output keeps its row. */
  function skippedOver(base: Omit<MatrixSample, "status" | "ms" | "costUsd">): MatrixSample {
    const sample: MatrixSample = {
      ...base,
      status: "skip",
      errorCode: "budget_cap",
      ms: 0,
      costUsd: null,
    };
    ledger.record(sample);
    return sample;
  }

  /** One judge call of the online path, measured and recorded; refuses once the cap is near. */
  async function judgeOnce({
    cell,
    model,
    resultType,
    trace,
    rerun,
  }: {
    cell: string;
    model: string;
    resultType: JudgeKind;
    trace: MatrixTrace;
    rerun?: number;
  }): Promise<MatrixSample> {
    const base = {
      cell,
      provider: model.split("/")[0]!,
      model,
      kind: `llm_judge.${resultType}`,
      fixture: trace.id,
      ...(rerun === undefined ? {} : { rerun }),
    };
    if (!ledger.admit(CALL_ESTIMATE_USD)) return skippedOver(base);
    const started = performance.now();
    let sample: MatrixSample;
    try {
      const result = await ctx.judge.judge({
        projectId: MATRIX_PROJECT_ID,
        evaluatorType: JUDGE_TYPES[resultType].evaluatorType,
        engine: { kind: "llm_judge", resultType },
        settings: { model, ...JUDGE_TYPES[resultType].settings },
        data: { input: trace.input, output: trace.output },
        droppedCategories: [],
      });
      sample = { ...base, ...outcomeOf(result), ms: performance.now() - started };
    } catch (error) {
      sample = {
        ...base,
        status: "fail",
        ...thrownOf(error),
        ms: performance.now() - started,
        costUsd: null,
      };
    }
    ledger.record(sample, { reservedUsd: CALL_ESTIMATE_USD });
    return sample;
  }

  it("judges a pass/fail smoke trace on every configured model", async () => {
    for (const model of listOf(env.MATRIX_SMOKE_MODELS)) {
      const sample = await judgeOnce({
        cell: "llm_judge.smoke",
        model,
        resultType: "pass_fail",
        trace: MATRIX_TRACES[0]!,
      });
      console.log(JSON.stringify(sample));
    }
    expect(ledger.spentUsd).toBeLessThan(CAP_USD);
    expect(
      modelsOverFailLimit({ samples: ledger.samples, cell: (name) => name === "llm_judge.smoke" }),
    ).toEqual([]);
  }, 600_000);

  it("judges every result type on every configured model", async () => {
    const traces = MATRIX_TRACES.filter((_, index) => index % 3 === 0);
    for (const model of listOf(env.MATRIX_JUDGE_MODELS)) {
      for (const resultType of Object.keys(JUDGE_TYPES) as JudgeKind[]) {
        await inParallel(traces, 5, (trace) =>
          judgeOnce({ cell: `llm_judge.${resultType}`, model, resultType, trace }),
        );
      }
      console.log(`judged ${model}; spend ${ledger.spentUsd.toFixed(4)} USD`);
    }
    expect(ledger.spentUsd).toBeLessThan(CAP_USD);
    expect(
      modelsOverFailLimit({
        samples: ledger.samples,
        cell: (name) => name.startsWith("llm_judge.") && name !== "llm_judge.smoke",
      }),
    ).toEqual([]);
  }, 1_800_000);

  /** Measures one model-provider call that is not a judge run, recording its outcome. */
  async function measure({
    cell,
    model,
    kind,
    call,
  }: {
    cell: string;
    model: string;
    kind: string;
    call: () => Promise<{ verdict: unknown; costUsd: number | null }>;
  }): Promise<MatrixSample> {
    const base = { cell, provider: model.split("/")[0]!, model, kind };
    if (!ledger.admit(CALL_ESTIMATE_USD)) return skippedOver(base);
    const started = performance.now();
    let sample: MatrixSample;
    try {
      const answered = await call();
      sample = { ...base, status: "pass", ...answered, ms: performance.now() - started };
    } catch (error) {
      sample = {
        ...base,
        status: "fail",
        ...thrownOf(error),
        ms: performance.now() - started,
        costUsd: null,
      };
    }
    ledger.record(sample, { reservedUsd: CALL_ESTIMATE_USD });
    return sample;
  }

  it("names topics the way topic clustering does on every judge model", async () => {
    const schema = z.object({
      topics: z.array(z.object({ name: z.string(), description: z.string() })).min(1),
    });
    const user = MATRIX_TRACES.slice(0, 12)
      .map((trace, index) => `${index + 1}. ${trace.input}`)
      .join("\n");
    for (const model of listOf(env.MATRIX_JUDGE_MODELS)) {
      for (let attempt = 0; attempt < 3; attempt++) {
        await measure({
          cell: "topic_clustering.naming",
          model,
          kind: "topic.naming",
          call: async () => {
            const answer = await ctx.models.judgeStructured({
              projectId: MATRIX_PROJECT_ID,
              featureKey: "analytics.topic_clustering_llm",
              model,
              system: "Group the user messages into at most four short topics.",
              messages: [{ role: "user", content: [{ type: "text", text: user }] }],
              schema,
              timeoutMs: 60_000,
              deterministic: true,
              maxRetries: 0,
            });
            return { verdict: answer.object.topics.length, costUsd: answer.costUsd };
          },
        });
      }
    }
    expect(ledger.spentUsd).toBeLessThan(CAP_USD);
    expect(
      modelsOverFailLimit({
        samples: ledger.samples,
        cell: (name) => name === "topic_clustering.naming",
      }),
    ).toEqual([]);
  }, 600_000);

  it("embeds texts the way topic clustering does on every embeddings model", async () => {
    const texts = MATRIX_TRACES.slice(0, 8).map((trace) => trace.input);
    const featureKey = "analytics.topic_clustering_embeddings";
    for (const model of listOf(env.MATRIX_EMBEDDING_MODELS)) {
      await ctx.models.setDefault(
        { scope: { scopeType: "PROJECT", scopeId: MATRIX_PROJECT_ID }, key: featureKey, model },
        { id: "user-matrix" },
      );
      for (let attempt = 0; attempt < 3; attempt++) {
        await measure({
          cell: "topic_clustering.embeddings",
          model,
          kind: "topic.embeddings",
          call: async () => {
            const result = await ctx.models.embedTexts({
              projectId: MATRIX_PROJECT_ID,
              featureKey,
              texts,
            });
            const dimensions = result.embeddings[0]?.length ?? 0;
            return {
              verdict: `${result.model} x${dimensions} tokens=${result.tokens}`,
              costUsd: result.costUsd,
            };
          },
        });
      }
    }
    expect(ledger.spentUsd).toBeLessThan(CAP_USD);
    expect(
      modelsOverFailLimit({
        samples: ledger.samples,
        cell: (name) => name === "topic_clustering.embeddings",
      }),
    ).toEqual([]);
  }, 600_000);

  it("reruns the 30 traces five times on every flip-rate model", async () => {
    const reruns = Number(env.MATRIX_RERUNS ?? "5");
    for (const model of listOf(env.MATRIX_FLIP_MODELS)) {
      const jobs = MATRIX_TRACES.flatMap((trace) =>
        Array.from({ length: reruns }, (_, rerun) => ({ trace, rerun })),
      );
      await inParallel(jobs, 6, ({ trace, rerun }) =>
        judgeOnce({ cell: "flip_rate", model, resultType: "pass_fail", trace, rerun }),
      );
      console.log(`flip run ${model}; spend ${ledger.spentUsd.toFixed(4)} USD`);
    }
    expect(ledger.spentUsd).toBeLessThan(CAP_USD);
    expect(
      modelsOverFailLimit({ samples: ledger.samples, cell: (name) => name === "flip_rate" }),
    ).toEqual([]);
  }, 1_800_000);
});
