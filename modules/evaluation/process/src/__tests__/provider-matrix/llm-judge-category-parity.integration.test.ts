/**
 * @vitest-environment node
 * Category judge parity replay: labelled category cases (agent conversations, long transcripts)
 * through the online LLM judge, written as JSON lines to compare with langevals' llm_category on
 * the same prompt, categories and model. Runs only with EVALUATION_PROVIDER_MATRIX=1.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

import { startNlpgoSubprocess, type NlpgoSubprocess } from "@langwatch/test-harness/nlpgo";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MATRIX_PROJECT_ID, matrixJudge, matrixRowsOf } from "./provider-matrix.harness.ts";

const env = process.env;
const enabled = env.EVALUATION_PROVIDER_MATRIX === "1";

/** One case as the parity scripts write it: the evaluator's settings, the content, the label. */
type CategoryCase = {
  id: string;
  group: string;
  prompt: string;
  categories: { name: string; description: string }[];
  input: string;
  output: string;
  expected: string;
};

function casesOf(path: string): CategoryCase[] {
  const only = (env.MATRIX_CATEGORY_ONLY ?? "").split(",").filter(Boolean);
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CategoryCase)
    .filter((entry) => only.length === 0 || only.some((id) => entry.id.includes(id)));
}

/** Runs `work` over `items` with at most `limit` in flight. */
async function pooled<T>({
  items,
  limit,
  work,
}: {
  items: readonly T[];
  limit: number;
  work: (item: T) => Promise<void>;
}): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: limit }, async () => {
    while (next < items.length) await work(items[next++]!);
  });
  await Promise.all(lanes);
}

describe.skipIf(!enabled)("category judge parity replay", () => {
  let nlpgo: NlpgoSubprocess;
  let ctx: Awaited<ReturnType<typeof matrixJudge>>;
  const { rows } = matrixRowsOf(env);

  beforeAll(async () => {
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
  });

  it("judges every category case on every model", async () => {
    const casesPath = env.MATRIX_CATEGORY_CASES;
    const out = env.MATRIX_OUT;
    const models = (env.MATRIX_JUDGE_MODELS ?? "").split(",").filter(Boolean);
    expect(casesPath, "MATRIX_CATEGORY_CASES names no case file").toBeTruthy();
    expect(models, "MATRIX_JUDGE_MODELS names no judge model").not.toEqual([]);
    const reruns = Number(env.MATRIX_RERUNS ?? "1");
    const cases = casesOf(casesPath!);
    if (out && env.MATRIX_APPEND !== "1") writeFileSync(out, "");
    const jobs = models.flatMap((model) =>
      cases.flatMap((entry) =>
        Array.from({ length: reruns }, (_, rerun) => ({ model, entry, rerun })),
      ),
    );
    await pooled({
      items: jobs,
      limit: Number(env.MATRIX_CONCURRENCY ?? "4"),
      work: async ({ model, entry, rerun }) => {
        const started = performance.now();
        const row: Record<string, unknown> = {
          id: entry.id,
          group: entry.group,
          engine: "ts",
          model,
          rerun,
          expected: entry.expected,
        };
        try {
          const result = await ctx.judge.judge({
            projectId: MATRIX_PROJECT_ID,
            evaluatorType: "langevals/llm_category",
            engine: { kind: "llm_judge", resultType: "category" },
            settings: { model, prompt: entry.prompt, categories: entry.categories },
            data: { input: entry.input, output: entry.output },
            droppedCategories: [],
          });
          const tokens = (result as { judgeTokens?: { input?: number; output?: number } })
            .judgeTokens;
          Object.assign(row, {
            status: result.status,
            label: result.status === "processed" ? result.label : undefined,
            details: (result.details ?? "").slice(0, 600),
            costUsd: result.status === "processed" ? (result.cost?.amount ?? null) : null,
            usage: tokens ? { input: tokens.input, output: tokens.output } : null,
          });
        } catch (error) {
          Object.assign(row, { status: "error", error: String(error).slice(0, 300) });
        }
        row.ms = performance.now() - started;
        if (out) appendFileSync(out, `${JSON.stringify(row)}\n`);
        console.log(entry.id, rerun, row.status, row.label ?? row.error ?? row.details);
      },
    });
  }, 3_600_000);
});
