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
  systemone: "INSTANT_EVAL_GATEWAY_API_KEY",
  anthropic_messages: "INSTANT_EVAL_ANTHROPIC_API_KEY",
  openai_responses: "INSTANT_EVAL_OPENAI_API_KEY",
  gemini_generate_content: "INSTANT_EVAL_GEMINI_API_KEY",
};

export type LiveSetup = Readonly<{
  outcome: "ok";
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  keys: Readonly<Partial<Record<InstantEvalJudgeBackendKind, string>>>;
  /** Where the Anthropic and Gemini legs go: they have no EU host to call directly. */
  gatewayBaseUrl?: string;
}>;

/** The kinds a live run reaches only through the gateway: they have no EU host to call. */
const GATEWAY_ONLY_KINDS: readonly InstantEvalJudgeBackendKind[] = [
  "systemone",
  "anthropic_messages",
  "gemini_generate_content",
];

/** A gateway leg authenticates with the gateway's virtual key, never a vendor key. */
function keyVariableOf({
  kind,
  viaGateway,
}: {
  kind: InstantEvalJudgeBackendKind;
  viaGateway: boolean;
}): string {
  return viaGateway && GATEWAY_ONLY_KINDS.includes(kind)
    ? "INSTANT_EVAL_GATEWAY_API_KEY"
    : KEY_VARIABLES[kind];
}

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
  const gatewayBaseUrl = env.INSTANT_EVAL_GATEWAY_BASE_URL?.trim() || void 0;
  if (gatewayBaseUrl && !gatewayBaseUrl.startsWith("https://")) {
    return refuseLiveRun("INSTANT_EVAL_GATEWAY_BASE_URL must use https");
  }
  const gatewayOnly = enabled.filter(([, backend]) => GATEWAY_ONLY_KINDS.includes(backend.kind));
  if (gatewayOnly.length > 0 && !gatewayBaseUrl) {
    return refuseLiveRun(
      `these backends are reached only through the gateway, so set INSTANT_EVAL_GATEWAY_BASE_URL: ${gatewayOnly.map(([name]) => name).join(", ")}`,
    );
  }
  const chain = SecretsChain.start({ environment: env }).withEnv();
  const keys: Partial<Record<InstantEvalJudgeBackendKind, string>> = {};
  const missing: string[] = [];
  for (const [name, backend] of enabled) {
    const variable = keyVariableOf({
      kind: backend.kind,
      viaGateway: gatewayBaseUrl !== undefined,
    });
    const key = await chain.fetch(variable);
    if (key === undefined) missing.push(`${name} (${variable})`);
    else keys[backend.kind] = key;
  }
  if (missing.length > 0)
    return refuseLiveRun(`no key for the enabled backends: ${missing.join(", ")}`);
  return {
    outcome: "ok",
    table: table.data,
    pricing: pricing.data,
    keys,
    ...(gatewayBaseUrl ? { gatewayBaseUrl } : {}),
  };
}
