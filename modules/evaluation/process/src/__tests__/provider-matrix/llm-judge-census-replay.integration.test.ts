/**
 * @vitest-environment node
 * Census replay of the LLM judge baseline on the online path: the same labelled cases the
 * decision legs answer, through nlpgo to each EU-placed model, with every host nlpgo dialled.
 * Runs only with EVALUATION_PROVIDER_MATRIX=1.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";

import {
  judgeCensusCases,
  judgeCensusText,
  regionOfHost,
  scoreJudgeCensus,
  startEgressRecorder,
  type EgressConnection,
  type EgressRecorder,
  type JudgeCensusAnswer,
  type JudgeCensusCase,
} from "@langwatch/test-harness/judge-census";
import { startNlpgoSubprocess, type NlpgoSubprocess } from "@langwatch/test-harness/nlpgo";
import { nowEpochMs } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { EvaluationLlmJudgeService } from "../../features/execution/services/evaluation-llm-judge.service.ts";
import {
  MATRIX_PROJECT_ID,
  MatrixLedger,
  matrixJudge,
  matrixRowsOf,
  outcomeOf,
  thrownOf,
  type MatrixSample,
} from "./provider-matrix.harness.ts";

const env = process.env;
const enabled = env.EVALUATION_PROVIDER_MATRIX === "1";
const CAP_USD = Number(env.MATRIX_CAP_USD ?? "15");
const RERUNS = Number(env.MATRIX_RERUNS ?? "2");
const ONLY_GROUPS = (env.MATRIX_CENSUS_GROUPS ?? "").split(",").filter(Boolean);
/** The input price, USD per million tokens, a call's reservation assumes; above any judge used. */
const MAX_USD_PER_MILLION = Number(env.MATRIX_MAX_USD_PER_MILLION ?? "2.5");

/** What one call reserves against the cap while in flight: a token per byte at the top price. */
function reservationOf(entry: JudgeCensusCase): number {
  const bytes = Buffer.byteLength(judgeCensusText(entry), "utf8");
  return Math.max(0.01, (bytes / 1_000_000) * MAX_USD_PER_MILLION);
}

/** The census question as a pass/fail judge prompt: passed means the answer is yes. */
function promptOf(entry: JudgeCensusCase): string {
  return `${entry.question}\nReturn true when the answer to this question is yes, and false when it is no.`;
}

/** One online-path judge call on one case, recorded in the ledger; quota refusals are marked. */
async function judgeCase({
  judge,
  ledger,
  model,
  entry,
  rerun,
}: {
  judge: EvaluationLlmJudgeService;
  ledger: MatrixLedger;
  model: string;
  entry: JudgeCensusCase;
  rerun: number;
}): Promise<JudgeCensusAnswer & { isQuota: boolean }> {
  const base = {
    cell: `census.${entry.group}`,
    provider: model.split("/")[0]!,
    model,
    kind: "llm_judge.pass_fail",
    fixture: entry.id,
    rerun,
  };
  const started = performance.now();
  let sample: MatrixSample;
  let verdict: boolean | undefined;
  try {
    const result = await judge.judge({
      projectId: MATRIX_PROJECT_ID,
      evaluatorType: "langevals/llm_boolean",
      engine: { kind: "llm_judge", resultType: "pass_fail" },
      settings: { model, prompt: promptOf(entry) },
      data: {
        input: entry.input,
        output: entry.output || "The conversation in the input is the answer under test.",
      },
      droppedCategories: [],
    });
    verdict =
      result.status === "processed" && typeof result.passed === "boolean"
        ? result.passed
        : undefined;
    sample = { ...base, ...outcomeOf(result), ms: performance.now() - started };
  } catch (error) {
    const ms = performance.now() - started;
    sample = { ...base, status: "fail", ...thrownOf(error), ms, costUsd: null };
  }
  ledger.record(sample, { reservedUsd: reservationOf(entry) });
  const isQuota = /rate.?limit|\b429\b/i.test(`${sample.errorCode} ${sample.errorMessage}`);
  return { id: entry.id, rerun, verdict, isQuota };
}

/** Appends the tunnels one call opened, with the region each host names. */
function recordEgress({
  out,
  model,
  fixture,
  connections,
}: {
  out: string | undefined;
  model: string;
  fixture: string;
  connections: readonly EgressConnection[];
}): void {
  if (!out) return;
  for (const connection of connections) {
    const line = { model, fixture, ...connection, region: regionOfHost(connection.host) };
    appendFileSync(out, `${JSON.stringify(line)}\n`);
  }
}

/** One model over every case: its answers, the calls left unanswered, and the hosts it reached. */
async function judgeModel({
  judge,
  ledger,
  egress,
  egressOut,
  model,
  cases,
}: {
  judge: EvaluationLlmJudgeService;
  ledger: MatrixLedger;
  egress: EgressRecorder;
  egressOut: string | undefined;
  model: string;
  cases: readonly JudgeCensusCase[];
}): Promise<{
  answers: JudgeCensusAnswer[];
  unanswered: string[];
  quotaRefusals: number;
  hosts: string[];
}> {
  const answers: JudgeCensusAnswer[] = [];
  const unanswered: string[] = [];
  let quotaRefusals = 0;
  const modelMark = nowEpochMs();
  for (const entry of cases) {
    for (let rerun = 0; rerun < RERUNS; rerun++) {
      if (!ledger.admit(reservationOf(entry))) throw new Error("spend cap reached");
      const mark = nowEpochMs();
      const answer = await judgeCase({ judge, ledger, model, entry, rerun });
      answers.push(answer);
      // A provider's quota is the credential's limit, counted and reported, not the fit under test.
      if (answer.verdict === undefined && answer.isQuota) quotaRefusals++;
      if (answer.verdict === undefined && !answer.isQuota) unanswered.push(`${model} ${entry.id}`);
      recordEgress({ out: egressOut, model, fixture: entry.id, connections: egress.since(mark) });
    }
  }
  const hosts = [...new Set(egress.since(modelMark).map((connection) => connection.host))];
  return { answers, unanswered, quotaRefusals, hosts };
}

describe.skipIf(!enabled)("census replay of the LLM judge baseline", () => {
  let nlpgo: NlpgoSubprocess;
  let egress: EgressRecorder;
  let ctx: Awaited<ReturnType<typeof matrixJudge>>;
  let ledger: MatrixLedger;
  const { rows } = matrixRowsOf(env);

  beforeAll(async () => {
    ledger = new MatrixLedger(env.MATRIX_OUT, CAP_USD);
    egress = await startEgressRecorder();
    const nlpInternalSecret = randomUUID();
    nlpgo = await startNlpgoSubprocess({
      environment: env,
      // Bifrost's HTTP providers take the outbound proxy; its Bedrock client takes HTTPS_PROXY.
      env: {
        LANGWATCH_NLP_INTERNAL_SECRET: nlpInternalSecret,
        LW_GATEWAY_OUTBOUND_PROXY: egress.url,
        HTTPS_PROXY: egress.url,
        NO_PROXY: "127.0.0.1,localhost",
      },
    });
    ctx = await matrixJudge({ nlpServiceUrl: nlpgo.baseUrl, nlpInternalSecret, rows });
  }, 600_000);
  afterAll(async () => {
    await ctx?.stop();
    await nlpgo?.stop();
    await egress?.stop();
  });

  it("answers every census case on every judge model, long transcripts included", async () => {
    const cases = judgeCensusCases().filter(
      (entry) => ONLY_GROUPS.length === 0 || ONLY_GROUPS.includes(entry.group),
    );
    const models = (env.MATRIX_JUDGE_MODELS ?? "").split(",").filter(Boolean);
    expect(models, "MATRIX_JUDGE_MODELS names no judge model").not.toEqual([]);
    expect(cases, "MATRIX_CENSUS_GROUPS matches no census case").not.toEqual([]);
    expect(Number.isInteger(RERUNS) && RERUNS > 0, "MATRIX_RERUNS is a positive integer").toBe(
      true,
    );
    const egressOut = env.MATRIX_EGRESS_OUT;
    if (egressOut) writeFileSync(egressOut, "");
    const scores: Record<string, unknown> = {};
    const unanswered: string[] = [];
    const silentModels: string[] = [];
    for (const model of models) {
      const run = await judgeModel({ judge: ctx.judge, ledger, egress, egressOut, model, cases });
      unanswered.push(...run.unanswered);
      if (run.answers.every((answer) => answer.verdict === undefined)) silentModels.push(model);
      scores[model] = {
        hosts: run.hosts,
        quotaRefusals: run.quotaRefusals,
        groups: scoreJudgeCensus({ cases, answers: run.answers }),
      };
      console.log(`census ${model}; spend ${ledger.spentUsd.toFixed(4)} USD`);
    }
    console.log(JSON.stringify({ spentUsd: ledger.spentUsd, scores }, null, 1));
    expect(unanswered).toEqual([]);
    expect(silentModels).toEqual([]);
    expect(ledger.spentUsd).toBeLessThan(CAP_USD);
  }, 3_600_000);
});
