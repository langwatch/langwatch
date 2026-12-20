/**
 * What the provider matrix runs on: a real model-provider application whose calls go through a
 * live nlpgo proxy to the provider, and the online path's LLM judge over it.
 */
import { writeFileSync, appendFileSync } from "node:fs";

import type { EvaluatorApi, SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import {
  modelProviderOverExecutionProxy,
  type ModelProviderTestRow,
} from "@langwatch/model-provider-process/testing";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { EvaluationLlmJudgeService } from "../../features/execution/services/evaluation-llm-judge.service.ts";

export const MATRIX_PROJECT_ID = "project-matrix";

/** The provider rows the environment holds credentials for; a provider with none is absent. */
export function matrixRowsOf(env: Readonly<Record<string, string | undefined>>): {
  rows: ModelProviderTestRow[];
  missing: Record<string, string>;
} {
  const rows: ModelProviderTestRow[] = [];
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
  if (env.MATRIX_OPENAI_API_KEY) {
    rows.push({ provider: "openai", customKeys: { OPENAI_API_KEY: env.MATRIX_OPENAI_API_KEY } });
  } else missing.openai = "no OpenAI key in the environment";
  return { rows, missing };
}

/** The online path's judge over a real model-provider application, its flag on. */
export async function matrixJudge({
  executionProxyBaseUrl,
  nlpInternalSecret,
  rows,
}: {
  executionProxyBaseUrl: string;
  nlpInternalSecret: string;
  rows: readonly ModelProviderTestRow[];
}): Promise<{ judge: EvaluationLlmJudgeService; models: ModelProviderApi }> {
  const models = await modelProviderOverExecutionProxy({
    executionProxyBaseUrl,
    nlpInternalSecret,
    rows,
  });
  const judge = EvaluationLlmJudgeService.create({
    models,
    flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    evaluators: createApiFixture<EvaluatorApi>({
      augmentResult: ({ result }) => result,
    }),
  });
  return { judge, models };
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
