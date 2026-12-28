/** One run of the capability suites: a live nlpgo, the judge over it, and what its calls cost. */
import { randomUUID } from "node:crypto";

import { startNlpgoSubprocess } from "@langwatch/test-harness/nlpgo";

import { MATRIX_PROMPT } from "./provider-matrix.fixtures.ts";
import {
  MATRIX_PROJECT_ID,
  MatrixLedger,
  matrixJudge,
  thrownOf,
  type MatrixSample,
} from "./provider-matrix.harness.ts";
import type { MatrixProviderRow } from "./provider-matrix.model-provider.ts";

export type MatrixContext = Awaited<ReturnType<typeof matrixJudge>>;
type MeasuredOutcome = Omit<MatrixSample, "cell" | "provider" | "model" | "kind" | "ms">;

const CALL_ESTIMATE_USD = 0.05;

/** The models a run measures, as `MATRIX_JUDGE_MODELS` lists them. */
export function matrixModelsOf(env: Readonly<Record<string, string | undefined>>): string[] {
  return (env.MATRIX_JUDGE_MODELS ?? "").split(",").filter(Boolean);
}

export class MatrixSession {
  static async start({
    env,
    rows,
    out,
  }: {
    env: NodeJS.ProcessEnv;
    rows: readonly MatrixProviderRow[];
    out: string | undefined;
  }): Promise<MatrixSession> {
    if (matrixModelsOf(env).length === 0) throw new Error("MATRIX_JUDGE_MODELS names no model");
    const nlpInternalSecret = randomUUID();
    const nlpgo = await startNlpgoSubprocess({
      environment: env,
      env: { LANGWATCH_NLP_INTERNAL_SECRET: nlpInternalSecret },
    });
    const contextOver = (providerRows: readonly MatrixProviderRow[]) =>
      matrixJudge({ nlpServiceUrl: nlpgo.baseUrl, nlpInternalSecret, rows: providerRows });
    const ledger = new MatrixLedger(out, Number(env.MATRIX_CAP_USD ?? "2"));
    try {
      const context = await contextOver(rows);
      return new MatrixSession(context, contextOver, ledger, () => nlpgo.stop());
    } catch (error) {
      await nlpgo.stop();
      throw error;
    }
  }

  private constructor(
    readonly context: MatrixContext,
    private readonly contextOver: (rows: readonly MatrixProviderRow[]) => Promise<MatrixContext>,
    readonly ledger: MatrixLedger,
    private readonly stopNlpgo: () => Promise<void>,
  ) {}

  async stop(): Promise<void> {
    console.log(`matrix spend ${this.ledger.spentUsd.toFixed(4)} USD`);
    try {
      await this.context.stop();
    } finally {
      await this.stopNlpgo();
    }
  }

  /** Runs `use` over other provider rows, and stops them whatever it does. */
  async withRows<T>(
    rows: readonly MatrixProviderRow[],
    use: (context: MatrixContext) => Promise<T>,
  ): Promise<T> {
    const context = await this.contextOver(rows);
    try {
      return await use(context);
    } finally {
      await context.stop();
    }
  }

  /** One measured call; a thrown error is a failed sample. */
  async measured({
    cell,
    model,
    call,
  }: {
    cell: string;
    model: string;
    call: () => Promise<MeasuredOutcome>;
  }): Promise<MatrixSample> {
    const base = { cell, provider: model.split("/")[0]!, model, kind: cell };
    if (!this.ledger.admit(CALL_ESTIMATE_USD)) throw new Error("the spend cap is reached");
    const started = performance.now();
    let sample: MatrixSample;
    try {
      sample = { ...base, ...(await call()), ms: performance.now() - started };
    } catch (error) {
      const ms = performance.now() - started;
      sample = { ...base, status: "fail", ...thrownOf(error), ms, costUsd: null };
    }
    this.ledger.record(sample, { reservedUsd: CALL_ESTIMATE_USD });
    return sample;
  }

  /** One pass/fail judge call of the online path over `context`. */
  judgePassFail({
    context = this.context,
    model,
    data,
    prompt = MATRIX_PROMPT,
    ttl,
  }: {
    context?: MatrixContext;
    model: string;
    data: Record<string, unknown>;
    prompt?: string;
    ttl?: "5m";
  }) {
    return context.judge.judge({
      projectId: MATRIX_PROJECT_ID,
      evaluatorType: "langevals/llm_boolean",
      engine: { kind: "llm_judge", resultType: "pass_fail" },
      settings: { model, prompt },
      data,
      droppedCategories: [],
      monitorId: "monitor-matrix",
      ...(ttl ? { promptCache: { ttl, stableVariables: ["policy"] } } : {}),
    });
  }
}
