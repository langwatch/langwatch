/**
 * What the provider matrix runs on: a real model-provider application whose calls go through a
 * live nlpgo proxy to the provider, and the online path's LLM judge over it.
 */
import { writeFileSync, appendFileSync } from "node:fs";

import type { EvaluatorApi, SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { EvaluationLlmJudgeService } from "../../features/execution/services/evaluation-llm-judge.service.ts";
import { judgeFiles } from "../support/judge-files.fixtures.ts";
import {
  MATRIX_ORGANIZATION_ID,
  modelProviderOverNlpgo,
  type MatrixProviderRow,
} from "./provider-matrix.model-provider.ts";

export const MATRIX_PROJECT_ID = "project-matrix";

/** The providers one API key opens, each with the base URL field its row takes, if any. */
const KEYED_PROVIDERS: readonly { provider: string; key: string; endpoint?: string }[] = [
  { provider: "openai", key: "OPENAI_API_KEY", endpoint: "OPENAI_BASE_URL" },
  { provider: "anthropic", key: "ANTHROPIC_API_KEY", endpoint: "ANTHROPIC_BASE_URL" },
  { provider: "gemini", key: "GEMINI_API_KEY" },
  { provider: "mistral", key: "MISTRAL_API_KEY", endpoint: "MISTRAL_BASE_URL" },
  // Any OpenAI-compatible address, such as our own gateway in front of a provider above.
  { provider: "custom", key: "CUSTOM_API_KEY", endpoint: "CUSTOM_BASE_URL" },
];

function listOf(value: string | undefined): string[] {
  return (value ?? "").split(",").filter(Boolean);
}

/** The provider rows the environment holds credentials for; a provider with none is absent. */
export function matrixRowsOf(env: Readonly<Record<string, string | undefined>>): {
  rows: MatrixProviderRow[];
  missing: Record<string, string>;
} {
  const rows: MatrixProviderRow[] = [];
  const missing: Record<string, string> = {};
  if (env.MATRIX_AWS_ACCESS_KEY_ID && env.MATRIX_AWS_SECRET_ACCESS_KEY) {
    rows.push({
      provider: "bedrock",
      customKeys: {
        AWS_ACCESS_KEY_ID: env.MATRIX_AWS_ACCESS_KEY_ID,
        AWS_SECRET_ACCESS_KEY: env.MATRIX_AWS_SECRET_ACCESS_KEY,
        AWS_REGION_NAME: env.MATRIX_AWS_REGION ?? "eu-central-1",
      },
      customModels: (env.MATRIX_BEDROCK_MODELS ?? "").split(",").filter(Boolean),
      customEmbeddingsModels: (env.MATRIX_BEDROCK_EMBEDDINGS ?? "").split(",").filter(Boolean),
    });
  } else missing.bedrock = "no AWS key pair in the environment";
  if (env.MATRIX_AZURE_OPENAI_API_KEY && env.MATRIX_AZURE_OPENAI_ENDPOINT) {
    rows.push({
      provider: "azure",
      customKeys: {
        AZURE_OPENAI_API_KEY: env.MATRIX_AZURE_OPENAI_API_KEY,
        AZURE_OPENAI_ENDPOINT: env.MATRIX_AZURE_OPENAI_ENDPOINT,
      },
      customModels: (env.MATRIX_AZURE_MODELS ?? "").split(",").filter(Boolean),
      customEmbeddingsModels: (env.MATRIX_AZURE_EMBEDDINGS ?? "").split(",").filter(Boolean),
    });
  } else missing.azure = "no Azure OpenAI key and endpoint in the environment";
  for (const { provider, key, endpoint } of KEYED_PROVIDERS) {
    const apiKey = env[`MATRIX_${key}`];
    if (!apiKey) {
      missing[provider] = `no ${key} in the environment`;
      continue;
    }
    const customKeys: Record<string, string> = { [key]: apiKey };
    // A stand-in server, or our own gateway in front of the same provider.
    const baseUrl = endpoint === undefined ? undefined : env[`MATRIX_${endpoint}`];
    if (endpoint !== undefined && baseUrl) customKeys[endpoint] = baseUrl;
    const customModels = provider === "custom" ? listOf(env.MATRIX_CUSTOM_MODELS) : [];
    rows.push({ provider, customKeys, customModels });
  }
  return { rows, missing };
}

/** The rows with keys no provider accepts, sent to each provider's own address. */
export function withRefusedKeys(rows: readonly MatrixProviderRow[]): MatrixProviderRow[] {
  return rows.map((row) => ({
    ...row,
    customKeys: Object.fromEntries(
      Object.entries(row.customKeys).flatMap(([name, value]) => {
        if (name.endsWith("_BASE_URL")) return [];
        return [
          [name, name.endsWith("_KEY") || name.endsWith("_KEY_ID") ? refusedKeyOf(value) : value],
        ];
      }),
    ),
  }));
}

/** A key of the same shape as `key`, its every letter and digit replaced. */
function refusedKeyOf(key: string): string {
  return key.replace(/[a-z]/g, "x").replace(/[A-Z]/g, "X").replace(/[0-9]/g, "0");
}

/** The online path's judge over a real model-provider application, its flag on. */
export async function matrixJudge({
  nlpServiceUrl,
  nlpInternalSecret,
  rows,
}: {
  nlpServiceUrl: string;
  nlpInternalSecret: string;
  rows: readonly MatrixProviderRow[];
}): Promise<{
  judge: EvaluationLlmJudgeService;
  models: ModelProviderApi;
  stop: () => Promise<void>;
}> {
  const { models, stop } = await modelProviderOverNlpgo({ nlpServiceUrl, nlpInternalSecret, rows });
  const judge = EvaluationLlmJudgeService.create({
    media: judgeFiles(),
    models,
    flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
    projects: createApiFixture<ProjectApi>({
      findOrganizationId: async () => MATRIX_ORGANIZATION_ID,
    }),
    evaluators: createApiFixture<EvaluatorApi>({
      augmentResult: ({ result }) => result,
    }),
    // Every block counts as repeating, so a call that asks for a cache gets its marker.
    stableBlocks: { stableBlockRepeats: async () => true, stableBlockSent: async () => {} },
    nlpServiceUrl: "http://nlp:5561",
  });
  return { judge, models, stop };
}

/** One measured call: its outcome, wall time and the cost our own path priced. */
export type MatrixSample = {
  cell: string;
  provider: string;
  model: string;
  kind: string;
  fixture?: string;
  rerun?: number;
  status: "pass" | "fail" | "skip";
  verdict?: unknown;
  errorCode?: string;
  errorMessage?: string;
  ms: number;
  costUsd: number | null;
  inputTokens?: number;
  outputTokens?: number;
};

/** Reads a judge result into a sample's outcome fields. */
export function outcomeOf(
  result: SingleEvaluationResult,
): Pick<
  MatrixSample,
  "status" | "verdict" | "errorCode" | "errorMessage" | "costUsd" | "inputTokens" | "outputTokens"
> {
  if (result.status === "processed") {
    const { judgeTokens } = result as { judgeTokens?: { input: number } };
    return {
      status: "pass",
      verdict: result.label ?? result.passed ?? result.score,
      costUsd: typeof result.cost?.amount === "number" ? result.cost.amount : null,
      inputTokens: judgeTokens?.input,
    };
  }
  if (result.status === "skipped") {
    return { status: "skip", errorMessage: result.details ?? undefined, costUsd: null };
  }
  return {
    status: "fail",
    errorCode: result.error_type,
    errorMessage: result.details,
    costUsd: null,
  };
}

/**
 * Appends samples as JSON lines to the run's output file. Spent plus the estimates reserved by
 * calls still in flight guards the cap.
 */
export class MatrixLedger {
  private spent = 0;
  private reserved = 0;
  readonly samples: MatrixSample[] = [];
  constructor(
    private readonly path: string | undefined,
    private readonly capUsd: number,
  ) {
    if (path) writeFileSync(path, "");
  }
  /** Records a sample, releasing the estimate its call reserved. */
  record(sample: MatrixSample, { reservedUsd = 0 }: { reservedUsd?: number } = {}): void {
    this.reserved -= reservedUsd;
    this.spent += sample.costUsd ?? 0;
    this.samples.push(sample);
    if (this.path) appendFileSync(this.path, `${JSON.stringify(sample)}\n`);
  }
  get spentUsd(): number {
    return this.spent;
  }
  /** Reserves `estimateUsd` for one call when it still fits under the cap. */
  admit(estimateUsd: number): boolean {
    if (this.spent + this.reserved + estimateUsd >= this.capUsd) return false;
    this.reserved += estimateUsd;
    return true;
  }
}

/** The share of a model's calls in one cell that may fail before the run fails. */
export const MATRIX_FAIL_SHARE_LIMIT = 0.2;

/** A provider's quota answer: a limit of the credential, not of the code under test. */
function isRateLimited(sample: MatrixSample): boolean {
  return /rate.?limit|\b429\b|exceeded/i.test(
    `${sample.errorCode ?? ""} ${sample.errorMessage ?? ""}`,
  );
}

/**
 * The models whose failed calls in `cell`, rate limits left out, pass the stated share. A
 * provider limit expected for one credential (a Marketplace 403) still shows here, by design.
 */
export function modelsOverFailLimit({
  samples,
  cell,
}: {
  samples: readonly MatrixSample[];
  cell: (name: string) => boolean;
}): string[] {
  const byModel = new Map<string, { calls: number; failed: number }>();
  for (const sample of samples) {
    if (!cell(sample.cell) || sample.status === "skip" || isRateLimited(sample)) continue;
    const tally = byModel.get(sample.model) ?? { calls: 0, failed: 0 };
    tally.calls += 1;
    if (sample.status === "fail") tally.failed += 1;
    byModel.set(sample.model, tally);
  }
  return [...byModel]
    .filter(([, tally]) => tally.failed / tally.calls > MATRIX_FAIL_SHARE_LIMIT)
    .map(([model, tally]) => `${model}: ${tally.failed}/${tally.calls} failed`);
}

/** Errors thrown out of a call: their stable code and first line. */
export function thrownOf(error: unknown): { errorCode: string; errorMessage: string } {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : "thrown";
  let reasons = error instanceof Error ? error.message : String(error);
  if (typeof error === "object" && error !== null && "originalErrorMessage" in error) {
    reasons = String((error as { originalErrorMessage: unknown }).originalErrorMessage);
  }
  return { errorCode: code, errorMessage: reasons.split("\n")[0]!.slice(0, 300) };
}
