import { Config, type ConfigOf, isSaas, nodeEnvironment, zodErrorMessage } from "@langwatch/config";
import { z } from "zod";

import {
  instantEvalJudgeRoutePricingSchema,
  instantEvalJudgeRouteTableSchema,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
} from "./instant-eval-judge-route.ts";

/** Why a routing variable was set aside at start; the code an alert keys on (ADR-190). */
export type InstantEvalJudgeRoutingProblem = "routes_malformed" | "pricing_malformed";

/**
 * A routing variable that is set but cannot be read. It never refuses start: the judge logs it
 * once and runs unrouted, as if neither routing variable were set (ADR-190 decision 17).
 */
export interface InstantEvalJudgeMalformedSetting {
  readonly problem: InstantEvalJudgeRoutingProblem;
  readonly variable: "INSTANT_EVAL_JUDGE_ROUTES" | "INSTANT_EVAL_JUDGE_PRICING";
  /** What the parse found wrong; never the value, nor the JSON parser's echo of it. */
  readonly reason: string;
}

/** A reason is a log line, not a dump: a very long schema report is cut. */
const MAX_REASON_LENGTH = 1_000;

export function isInstantEvalJudgeMalformedSetting(
  value: unknown,
): value is InstantEvalJudgeMalformedSetting {
  return typeof value === "object" && value !== null && "problem" in value && "reason" in value;
}

/**
 * A JSON-valued routing variable read through `schema`; unset reads as undefined, and a value
 * that is not JSON or not what `schema` takes reads as a malformed setting, never a parse error.
 */
function routingEnvOf<T extends z.ZodType>({
  schema,
  noun,
  variable,
  problem,
}: {
  schema: T;
  /** What the variable holds, for the reason a malformed value is logged with. */
  noun: string;
  variable: InstantEvalJudgeMalformedSetting["variable"];
  problem: InstantEvalJudgeRoutingProblem;
}): z.ZodType<z.output<T> | InstantEvalJudgeMalformedSetting | undefined, string | undefined> {
  return z
    .string()
    .optional()
    .transform((raw): z.output<T> | InstantEvalJudgeMalformedSetting | undefined => {
      if (!raw?.trim()) return void 0;
      let json: unknown;
      try {
        json = JSON.parse(raw) as unknown;
      } catch {
        return { problem, variable, reason: "is not valid JSON" };
      }
      const parsed = schema.safeParse(json);
      if (parsed.success) return parsed.data;
      const found = zodErrorMessage(parsed.error).replace(/^Validation error: /, "");
      const reason = `is not a valid ${noun}: ${found}`.slice(0, MAX_REASON_LENGTH);
      return { problem, variable, reason };
    });
}

/**
 * The cloud classifier's settings, owned by the judge with its client (ADR-174 decision 13).
 * `JEV_API_KEY` resolves through `InstantEvalJudgeModule.secrets` (ADR-132), never this slice.
 */
export const instantEvalJudgeConfig = Config.define((c) => ({
  /** HTTPS only: the judge key travels in a header, so plaintext would send it in the clear. */
  classifierBaseUrl: c.env(
    "JEV_BASE_URL",
    z
      .string()
      .url()
      .refine((value) => value.startsWith("https://"), { message: "JEV_BASE_URL must use https" })
      .optional(),
  ),
  classifierModel: c.env("JEV_MODEL", z.string().optional()),
  /**
   * HTTPS only: the gateway's virtual key travels in a header. With `INSTANT_EVAL_GATEWAY_API_KEY`
   * the routed legs call the gateway, never the classifier leg; one alone refuses boot (ADR-190).
   */
  gatewayBaseUrl: c.env(
    "INSTANT_EVAL_GATEWAY_BASE_URL",
    z
      .string()
      .url()
      .refine((value) => value.startsWith("https://"), {
        message: "INSTANT_EVAL_GATEWAY_BASE_URL must use https",
      })
      .optional(),
  ),
  /** Input tokens per second the whole deployment may send. */
  globalTokensPerSecond: c.env(
    "INSTANT_EVAL_GLOBAL_TOKENS_PER_SECOND",
    z.coerce.number().positive().default(300_000),
  ),
  /** Input tokens per second one project may send. */
  tenantTokensPerSecond: c.env(
    "INSTANT_EVAL_TENANT_TOKENS_PER_SECOND",
    z.coerce.number().positive().default(150_000),
  ),
  /**
   * The router's route table (JSON); unset, every slot asks the hosted classifier alone. A value
   * that cannot be read is carried as malformed and turns routing off, never a refused start.
   */
  judgeRoutes: c.env(
    "INSTANT_EVAL_JUDGE_ROUTES",
    routingEnvOf({
      schema: instantEvalJudgeRouteTableSchema,
      noun: "route table",
      variable: "INSTANT_EVAL_JUDGE_ROUTES",
      problem: "routes_malformed",
    }),
  ),
  /**
   * Per-backend prices for routed calls (JSON); unset, the hosted classifier's published rate.
   * Malformed, it turns routing off with the table, as `judgeRoutes` does.
   */
  judgeRoutePricing: c.env(
    "INSTANT_EVAL_JUDGE_PRICING",
    routingEnvOf({
      schema: instantEvalJudgeRoutePricingSchema,
      noun: "price list",
      variable: "INSTANT_EVAL_JUDGE_PRICING",
      problem: "pricing_malformed",
    }),
  ),
  /**
   * Where the routed OpenAI legs (Responses, decisions) go without the gateway; unset is OpenAI's
   * EU host. Read as given: a value that is not an https URL is logged and the EU host is used.
   * @see modules/instant-eval-judge/specs/instant-eval-judge-eu-residency.feature
   */
  openAiBaseUrl: c.env(
    "INSTANT_EVAL_OPENAI_BASE_URL",
    z
      .string()
      .optional()
      .transform((value) => (value?.trim() ? value.trim() : void 0)),
  ),
  /** LangWatch cloud: an install a judge call is answered on (ADR-174 decision 14). */
  isSaas,
  /** "development" marks a repository checkout, which judges with LangWatch's key too. */
  nodeEnvironment,
}));

export type InstantEvalJudgeServerConfig = ConfigOf<typeof instantEvalJudgeConfig>;

/**
 * Which routing settings the judge starts on. A route table or price list that cannot be read is
 * set aside with its partner, so the judge runs unrouted as if neither variable were set, and
 * never refuses start over an optional feature's config (ADR-190 decision 17).
 */
export interface InstantEvalJudgeRoutingSettings {
  readonly judgeRoutes: InstantEvalJudgeRouteTable | undefined;
  readonly judgeRoutePricing: InstantEvalJudgeRoutePricing | undefined;
  /** Each variable set aside; any one leaves both settings unset. */
  readonly malformed: readonly InstantEvalJudgeMalformedSetting[];
}

/** The table and prices to route on: both as read, or neither when either is malformed. */
export function instantEvalJudgeRoutingSettingsOf({
  judgeRoutes,
  judgeRoutePricing,
}: Pick<
  InstantEvalJudgeServerConfig,
  "judgeRoutes" | "judgeRoutePricing"
>): InstantEvalJudgeRoutingSettings {
  if (
    isInstantEvalJudgeMalformedSetting(judgeRoutes) ||
    isInstantEvalJudgeMalformedSetting(judgeRoutePricing)
  ) {
    const malformed = [judgeRoutes, judgeRoutePricing].filter(isInstantEvalJudgeMalformedSetting);
    return { judgeRoutes: undefined, judgeRoutePricing: undefined, malformed };
  }
  return { judgeRoutes, judgeRoutePricing, malformed: [] };
}
