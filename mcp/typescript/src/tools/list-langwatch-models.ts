import { getConfig } from "../config.ts";
import {
  holdsAccessToken,
  type LangWatchModel,
  type LangWatchModelPricing,
  listLangWatchModels,
} from "../langwatch-api-models.ts";
import { LangWatchApiError } from "../langwatch-api.ts";

const NEEDS_MODELS_CALL =
  "This caller cannot call LangWatch models in this project: it needs the models:call permission there. A signed-in person needs a project role that grants it, such as Member; an API key needs it among its own permissions.";

/** What each LangWatch model family does and the gateway routes that answer it. */
const JOBS: { prefix: string; job: string }[] = [
  {
    prefix: "langwatch/pii-",
    job: "Finds and redacts personal data. Routes: /v1/pii/detect, /v1/pii/redact",
  },
  {
    prefix: "langwatch/judge-",
    job: "Judges a conversation and answers in your JSON schema. Routes: /v1/chat/completions, /v1/responses",
  },
  {
    prefix: "langwatch/",
    job: "Answers yes or no, choice and score questions. Routes: /v1/systemone, /v1/decisions, /v1/chat/completions, /v1/responses",
  },
];

const usd = (value: number): string => `$${Number(value.toFixed(4))}`;

function priceOf(pricing: LangWatchModelPricing | undefined): string {
  if (!pricing) return "not listed";
  const average = pricing.is_average ? " (average)" : "";
  if (pricing.per_1m_characters_usd !== undefined) {
    return `${usd(pricing.per_1m_characters_usd)} per 1M characters${average}`;
  }
  const output = pricing.output_per_1m_tokens_usd ?? 0;
  const outputText = output === 0 ? "output free" : `${usd(output)} per 1M output tokens`;
  const tiers = pricing.tiers ?? [];
  if (tiers.length > 1) return `${tiersOf(tiers).join("; ")}; ${outputText}${average}`;
  return `${usd(pricing.input_per_1m_tokens_usd ?? 0)} per 1M input tokens, ${outputText}${average}`;
}

const tokens = (count: number): string => `${count.toLocaleString("en-US")} input tokens`;

/** Each tier as its price, the input tokens it covers, and the date it is charged from. */
function tiersOf(tiers: NonNullable<LangWatchModelPricing["tiers"]>): string[] {
  return tiers.map((tier, index) => {
    const previous = tiers[index - 1]?.below_input_tokens;
    const range = [
      previous === undefined ? undefined : `from ${tokens(previous)}`,
      tier.below_input_tokens === undefined
        ? undefined
        : `below ${tokens(tier.below_input_tokens)}`,
    ].filter(Boolean);
    const from = tier.charged_from ? `, charged from ${tier.charged_from}` : "";
    const where = range.length > 0 ? ` ${range.join(" and ")}` : "";
    return `${usd(tier.input_per_1m_tokens_usd ?? 0)} per 1M input tokens${where}${from}`;
  });
}

const jobOf = (model: LangWatchModel): string =>
  JOBS.find(({ prefix }) => model.id.startsWith(prefix))?.job ?? "Not described.";

/** How to call the listed models: the gateway takes only an API key bound to one project. */
function closingAdvice(): string {
  if (holdsAccessToken()) {
    return "Calling a model needs a LangWatch API key with models:call: the gateway does not take this sign-in. Every answer reports its cost in usage.cost_usd.";
  }
  if (getConfig().hosted === true) {
    return "Call them through the LangWatch gateway with an API key bound to one project that holds models:call; every answer reports its cost in usage.cost_usd.";
  }
  return "Call them through the LangWatch gateway with the same API key; every answer reports its cost in usage.cost_usd.";
}

/** Handles platform_list_models: each LangWatch model the key can call, its job and price. */
export async function handleListLangWatchModels(): Promise<string> {
  let listed;
  try {
    listed = await listLangWatchModels();
  } catch (error) {
    if (error instanceof LangWatchApiError && error.code === "permission_denied") {
      return NEEDS_MODELS_CALL;
    }
    throw error;
  }
  const models = listed.filter(({ id }) => id.startsWith("langwatch/"));
  if (models.length === 0) {
    return "No LangWatch models are available here: they may be off for this organization, or the key does not hold models:call in this project.";
  }
  const lines = [`# LangWatch models (${models.length})\n`];
  for (const model of models) {
    lines.push(
      `## ${model.id}`,
      `**Does**: ${jobOf(model)}`,
      `**Price**: ${priceOf(model.pricing)}`,
      "",
    );
  }
  lines.push(closingAdvice());
  return lines.join("\n");
}
