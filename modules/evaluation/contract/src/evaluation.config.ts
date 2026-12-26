import {
  allowedProxyHosts,
  blockLocalHttpCalls,
  foldCacheTtlSeconds,
  Config,
  isSaas,
  langevalsStagingThresholdBytes,
  langevalsStagingTtlSeconds,
  nlpServiceUrl,
  type ConfigOf,
} from "@langwatch/config";
import { defineBrowserConfig } from "@langwatch/config/public-app-config";
import type { Named } from "@langwatch/module";
import { z } from "zod";

const positiveInteger = z.coerce.number().int().positive();

/** Evaluator inputs up to this many bytes stay inline; larger ones go to a stored object. */
export const EVAL_INPUTS_INLINE_MAX_BYTES = 1024 * 1024;
/** Above this many bytes only the preview is kept: the full inputs are never uploaded. */
export const EVAL_INPUTS_HARD_CEILING_BYTES = 50 * 1024 * 1024;

/** A byte budget as the previous release read it: blank, under 1 or unusable keeps the default. */
const byteBudget = (fallback: number) =>
  z
    .string()
    .optional()
    .transform((raw) => {
      const parsed = Number(raw ?? "");
      return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : fallback;
    });

/**
 * Where this deployment's langevals answers. Evaluation owns the leaf; data-privacy holds the same
 * instance to reach Presidio itself (R5, Alex 2026-10-06), so the one variable has one meaning.
 */
export const { langevalsEndpoint } = Config.define((c) => ({
  langevalsEndpoint: c.env("LANGEVALS_ENDPOINT", z.string().optional()),
}));

/**
 * The langevals boundary this module owns (ARCHITECTURE §3.3): its endpoint,
 * the staging of oversized payloads, their hard caps, and the evaluator
 * switches the catalogue reports on. Absence of the endpoint composes no runtime.
 */
export const evaluationConfig = Config.define((c) => ({
  langevalsEndpoint,
  /** The NLP service LLM judges call their model through; absent, langevals judges them. */
  nlpServiceUrl,
  stagingThresholdBytes: langevalsStagingThresholdBytes,
  stagingTtlSeconds: langevalsStagingTtlSeconds,
  evaluationMaxPayloadBytes: c.env("EVAL_MAX_PAYLOAD_BYTES", positiveInteger.default(16_000_000)),
  topicClusteringMaxPayloadBytes: c.env(
    "TOPIC_CLUSTERING_MAX_PAYLOAD_BYTES",
    positiveInteger.default(180_000_000),
  ),
  inputsInlineMaxBytes: c.env(
    "LANGWATCH_EVAL_INPUTS_INLINE_MAX_BYTES",
    byteBudget(EVAL_INPUTS_INLINE_MAX_BYTES),
  ),
  inputsHardCeilingBytes: c.env(
    "LANGWATCH_EVAL_INPUTS_HARD_CEILING_BYTES",
    byteBudget(EVAL_INPUTS_HARD_CEILING_BYTES),
  ),
  azureContentSafetyEndpoint: c.env("AZURE_CONTENT_SAFETY_ENDPOINT", z.string().optional()),
  enablePresidio: c.env("LANGWATCH_ENABLE_PRESIDIO", z.string().optional()),
  // How long an evaluation keeps retrying while the evaluator service is down before it is
  // recorded as an error. At most 120: the group queue gives up after 25 attempts (about 2.6h
  // with its 10-minute backoff cap), and a longer window would block the group instead.
  evaluatorRetryWindowMinutes: c.env(
    "LANGWATCH_EVALUATOR_RETRY_WINDOW_MINUTES",
    positiveInteger.max(120).default(120),
  ),
  foldCacheTtlSeconds,
  /** The address fence a judge reads a public image or audio clip behind (ADR-238 decision 9). */
  blockLocalHttpCalls,
  allowedProxyHosts,
  /** LangWatch's own cloud, where those reads verify TLS. */
  isSaas,
}));

export type EvaluationServerConfig = ConfigOf<typeof evaluationConfig>;

/** All a browser learns: whether this deployment can run an evaluator at all. */
const evaluationWebConfigSchemaDefinition = z.strictObject({ langevals: z.boolean() });
export interface EvaluationWebConfigSchema extends Named<
  typeof evaluationWebConfigSchemaDefinition
> {}
export const evaluationWebConfigSchema: EvaluationWebConfigSchema =
  evaluationWebConfigSchemaDefinition;

export type EvaluationWebConfig = z.infer<typeof evaluationWebConfigSchema>;

export const evaluationBrowserConfig = defineBrowserConfig({
  schema: evaluationWebConfigSchema,
  project: (config: EvaluationServerConfig) => ({ langevals: Boolean(config.langevalsEndpoint) }),
});
