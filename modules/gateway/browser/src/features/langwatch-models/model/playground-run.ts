import {
  CREDITS_QUERY_KEY,
  CreditsQueryValue,
  PLAN_AND_BILLING_PATH,
} from "@langwatch/enterprise-billing-client";
import { type PlaygroundMode, playgroundModesOf } from "@langwatch/gateway-contract";
import {
  LANGWATCH_HOSTED_MODELS,
  type LangWatchHostedModel,
} from "@langwatch/model-provider-contract";

/** The words each mode goes by on the page. */
export const PLAYGROUND_MODE_LABELS: Readonly<Record<PlaygroundMode, string>> = {
  judge: "Judge",
  decision: "Decision",
  pii: "PII",
};

/** The models a run may pick, in catalogue order: every one that runs some mode. */
export function playgroundModels(): readonly LangWatchHostedModel[] {
  return LANGWATCH_HOSTED_MODELS.filter(
    (model) => playgroundModesOf({ model: model.id }).length > 0,
  );
}

/** The mode a model opens on: the one asked for when it runs it, else its first. */
export function playgroundModeFor({
  model,
  wanted,
}: {
  model: string;
  wanted: PlaygroundMode;
}): PlaygroundMode {
  const modes = playgroundModesOf({ model });
  return modes.includes(wanted) ? wanted : (modes[0] ?? wanted);
}

/** The exact cost: every charge is whole nano-dollars, so nine decimals never round it. */
export function playgroundCostText({ usd }: { usd: number }): string {
  if (usd === 0) return "0 USD";
  return `${usd.toFixed(9).replace(/\.?0+$/, "")} USD`;
}

/** A judge score out of 1, to two decimals at most: 0.8333 reads 0.83, 0.2 stays 0.2. */
export function playgroundScoreText({ score }: { score: number }): string {
  return String(Number(score.toFixed(2)));
}

export function playgroundLatencyText({ ms }: { ms: number }): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** A per-character price before the run, and what the text in the box would cost. */
export function playgroundPriceText({
  model,
  characters,
}: {
  model: LangWatchHostedModel;
  characters: number;
}): string | undefined {
  const price = model.listedPrice;
  if (price.unit !== "characters") return void 0;
  const per = `${price.usdPer1M.toFixed(2)} USD per 1M characters`;
  if (characters === 0) return per;
  const cost = (characters * price.usdPer1M) / 1_000_000;
  return `${per}, ${playgroundCostText({ usd: cost })} for ${characters.toLocaleString("en-US")} characters`;
}

/** An input's count against its limit, in the page's number format: "8,001 / 8,000 characters". */
export function playgroundCountText({ count, max }: { count: number; max: number }): string {
  return `${count.toLocaleString("en-US")} / ${max.toLocaleString("en-US")} characters`;
}

/** What the page offers when a run is refused, by its code; `other` reads the registry. */
export type PlaygroundRefusal =
  | Readonly<{ kind: "add_credits"; message: string }>
  | Readonly<{ kind: "accept_pii_price"; message: string }>
  | Readonly<{ kind: "not_enabled"; message: string }>
  | Readonly<{ kind: "other" }>;

const USED_UP = "Your prepaid credits are used up. Add credits to keep running models.";

/** A PII refusal reads by purchase history: never bought, ran out, or unknown (both true). */
const PII_CREDITS_COPY = {
  never: "PII runs are paid from prepaid credits. Add credits to run PII Redaction 1.",
  bought: USED_UP,
  unknown:
    "PII runs are paid from prepaid credits, and there are none left to pay for this one. Add credits to run it.",
} as const;

/** Credits just bought reach a run within a minute: the payer read is cached for 60 s. */
const CREDITS_ON_THEIR_WAY = "Your credits have not reached this run yet. Try again in a minute.";

export function playgroundRefusalOf({
  code,
  everBought,
  balanceUsd,
}: {
  code: string | undefined;
  /** Whether the organisation ever bought credits; undefined when the reader cannot see. */
  everBought?: boolean;
  /** The balance the page reads; above zero means the refusal came from a stale payer read. */
  balanceUsd?: number;
}): PlaygroundRefusal {
  if (code === "credits_required") {
    return {
      kind: "add_credits",
      message: "Runs are paid from prepaid credits. Add credits to run a model.",
    };
  }
  if (code === "credits_exhausted") return { kind: "add_credits", message: USED_UP };
  if (code === "pii_credits_required") {
    if (balanceUsd !== undefined && balanceUsd > 0) {
      return { kind: "add_credits", message: CREDITS_ON_THEIR_WAY };
    }
    if (everBought === undefined) return { kind: "add_credits", message: PII_CREDITS_COPY.unknown };
    return { kind: "add_credits", message: PII_CREDITS_COPY[everBought ? "bought" : "never"] };
  }
  if (code === "pii_price_not_accepted") {
    return {
      kind: "accept_pii_price",
      message: "An admin must accept the PII Redaction 1 price in Data privacy first.",
    };
  }
  if (code === "models_playground_not_enabled") {
    return { kind: "not_enabled", message: "The Playground is not on for this organisation yet." };
  }
  return { kind: "other" };
}

/** Plan & billing with Add credits open: where every credit refusal sends the reader. */
export function addCreditsAddress(): string {
  const query = new URLSearchParams({ [CREDITS_QUERY_KEY]: CreditsQueryValue.add });
  return `${PLAN_AND_BILLING_PATH}?${query.toString()}`;
}
