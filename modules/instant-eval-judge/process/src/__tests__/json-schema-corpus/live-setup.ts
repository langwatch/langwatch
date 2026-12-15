/**
 * What a live run reads from its setting: the route table, the prices and a key for each enabled
 * backend, each checked before anything can be sent.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import {
  type InstantEvalJudgeBackendKind,
  type InstantEvalJudgeRoutePricing,
  instantEvalJudgeRoutePricingSchema,
  type InstantEvalJudgeRouteTable,
  instantEvalJudgeRouteTableSchema,
} from "@langwatch/instant-eval-judge-contract";
import { SecretsChain } from "@langwatch/secrets";

import { type LiveRefusal, refuseLiveRun } from "./live-refusal.ts";

/** The environment variable each backend kind's key is read from, by name only, never printed. */
const KEY_VARIABLES: Record<InstantEvalJudgeBackendKind, string> = {
  jev: "JEV_API_KEY",
  decisions: "INSTANT_EVAL_DECISIONS_API_KEY",
  anthropic_messages: "INSTANT_EVAL_ANTHROPIC_API_KEY",
  openai_responses: "INSTANT_EVAL_OPENAI_API_KEY",
  gemini_generate_content: "INSTANT_EVAL_GEMINI_API_KEY",
};

export type LiveSetup = Readonly<{
  outcome: "ok";
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  keys: Readonly<Partial<Record<InstantEvalJudgeBackendKind, string>>>;
}>;

function parseJson(raw: string | undefined): unknown {
  if (!raw?.trim()) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

export async function readLiveSetup({
  env,
}: {
  env: Readonly<Record<string, string | undefined>>;
}): Promise<LiveRefusal | LiveSetup> {
  const table = instantEvalJudgeRouteTableSchema.safeParse(
    parseJson(env.INSTANT_EVAL_JUDGE_ROUTES),
  );
  if (!table.success)
    return refuseLiveRun("INSTANT_EVAL_JUDGE_ROUTES is missing or not a route table");
  const pricing = instantEvalJudgeRoutePricingSchema.safeParse(
    parseJson(env.INSTANT_EVAL_JUDGE_PRICING),
  );
  if (!pricing.success)
    return refuseLiveRun("INSTANT_EVAL_JUDGE_PRICING is missing or not a price list");
  const enabled = Object.entries(table.data.backends).filter(([, backend]) => backend.enabled);
  const unpriced = enabled.filter(([name]) => !pricing.data.backends[name]);
  if (unpriced.length > 0) {
    return refuseLiveRun(
      `no price for the enabled backends: ${unpriced.map(([name]) => name).join(", ")}`,
    );
  }
  const chain = SecretsChain.start({ environment: env }).withEnv();
  const keys: Partial<Record<InstantEvalJudgeBackendKind, string>> = {};
  const missing: string[] = [];
  for (const [name, backend] of enabled) {
    const key = await chain.fetch(KEY_VARIABLES[backend.kind]);
    if (key === undefined) missing.push(`${name} (${KEY_VARIABLES[backend.kind]})`);
    else keys[backend.kind] = key;
  }
  if (missing.length > 0)
    return refuseLiveRun(`no key for the enabled backends: ${missing.join(", ")}`);
  return { outcome: "ok", table: table.data, pricing: pricing.data, keys };
}
