import {
  allowedProxyHosts,
  blockLocalHttpCalls,
  foldCacheTtlSeconds,
  Config,
  isSaas,
  type ConfigOf,
} from "@langwatch/config";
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
 * The address of a langevals service. Evaluation calls none: it owns the leaf to tell an operator
 * the variable can go. Data-privacy holds the same instance to reach Presidio.
 */
export const { langevalsEndpoint } = Config.define((c) => ({
  langevalsEndpoint: c.env("LANGEVALS_ENDPOINT", z.string().optional()),
}));

/** What evaluation reads: its engines' addresses, the input caps and the catalogue's switches. */
export const evaluationConfig = Config.define((c) => ({
  langevalsEndpoint,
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
