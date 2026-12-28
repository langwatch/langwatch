/**
 * Where a routed leg goes when the judge calls providers directly, kept to EU hosts.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-eu-residency.feature
 */
import type { InstantEvalLlmJudgeWire } from "./instant-eval-llm-judge-wire.rules.ts";

/** OpenAI's EU data-residency host; the default for every direct OpenAI leg. */
export const INSTANT_EVAL_OPENAI_EU_ORIGIN = "https://eu.api.openai.com";

/** The configured origin when it is an https URL, else OpenAI's EU host and why it was refused. */
export function instantEvalOpenAiOriginOf(configured: string | undefined): {
  origin: string;
  refused?: "not_an_https_url";
} {
  if (!configured) return { origin: INSTANT_EVAL_OPENAI_EU_ORIGIN };
  if (!URL.canParse(configured) || new URL(configured).protocol !== "https:") {
    return { origin: INSTANT_EVAL_OPENAI_EU_ORIGIN, refused: "not_an_https_url" };
  }
  const url = new URL(configured);
  return { origin: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
}

/** Where a wire is sent off the gateway, or that it has no EU host to send to. */
export type InstantEvalLegRoute =
  | Readonly<{ outcome: "send"; url: string }>
  | Readonly<{ outcome: "no_eu_endpoint" }>;

/** The direct route of a wire; Anthropic and Gemini have no EU host off the gateway. */
export function instantEvalDirectRouteOf({
  wire,
  openAiOrigin,
}: {
  wire: InstantEvalLlmJudgeWire;
  openAiOrigin: string;
}): InstantEvalLegRoute {
  if (wire === "openai_responses") return { outcome: "send", url: `${openAiOrigin}/v1/responses` };
  return { outcome: "no_eu_endpoint" };
}
