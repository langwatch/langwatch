import { nowEpochMs, Temporal } from "@langwatch/time";

import { providerModelIdOf, vendorCatalogueIdsOf } from "./provider-catalogue-vendors.ts";

/**
 * The day each provider shuts a catalogue model down, from its own deprecations page, UTC. One
 * line hides a model from that provider's pickers from that day on; its price stays for old
 * traces. The same model at another provider (Bedrock, Azure) keeps its own dates.
 */
const MODEL_SHUTDOWN_DATES: Readonly<Record<string, string>> = {
  // https://developers.openai.com/api/docs/deprecations
  "openai/gpt-3.5-turbo-0613": "2024-09-13",
  "openai/gpt-5.1-codex": "2026-07-23",
  "openai/gpt-5.1-codex-max": "2026-07-23",
  "openai/gpt-5.1-codex-mini": "2026-07-23",
  "openai/gpt-5.2-codex": "2026-07-23",
  "openai/o3-deep-research": "2026-07-23",
  "openai/o4-mini-deep-research": "2026-07-23",
  "openai/gpt-5.2-chat": "2026-08-10",
  "openai/gpt-5.3-chat": "2026-08-10",
  // Undated there: the day the last gpt-3.5-turbo snapshot behind it shut down.
  "openai/gpt-3.5-turbo-16k": "2026-10-23",
  "openai/gpt-4": "2026-10-23",
  "openai/gpt-4-turbo": "2026-10-23",
  "openai/gpt-4.1-nano": "2026-10-23",
  "openai/gpt-4o-2024-05-13": "2026-10-23",
  "openai/gpt-image-1": "2026-10-23",
  "openai/o1": "2026-10-23",
  "openai/o1-pro": "2026-10-23",
  "openai/o3-mini": "2026-10-23",
  "openai/o3-mini-high": "2026-10-23",
  "openai/o4-mini": "2026-10-23",
  "openai/o4-mini-high": "2026-10-23",
  "openai/chatgpt-image-latest": "2026-12-01",
  "openai/gpt-image-1-mini": "2026-12-01",
  "openai/gpt-image-1.5": "2026-12-01",
  "openai/gpt-5": "2026-12-11",
  "openai/gpt-5-mini": "2026-12-11",
  "openai/gpt-5-nano": "2026-12-11",
  "openai/gpt-5-pro": "2026-12-11",
  "openai/o3": "2026-12-11",
  "openai/o3-pro": "2026-12-11",
  "openai/gpt-4o-mini-tts": "2027-01-06",
  "openai/tts-1": "2027-01-06",
  "openai/tts-1-hd": "2027-01-06",
  "openai/gpt-4.1": "2027-01-14",
  "openai/gpt-4.1-mini": "2027-01-14",
  "openai/gpt-4o": "2027-01-14",
  "openai/gpt-4o-2024-08-06": "2027-01-14",
  "openai/gpt-4o-2024-11-20": "2027-01-14",
  "openai/gpt-4o-mini": "2027-01-14",
  "openai/gpt-4o-mini-2024-07-18": "2027-01-14",
  "openai/gpt-audio": "2027-01-20",
  "openai/gpt-audio-mini": "2027-01-20",
  "openai/gpt-realtime": "2027-01-20",
  "openai/gpt-realtime-mini": "2027-01-20",
  "openai/gpt-image-2": "2027-02-10",
  "openai/gpt-4o-mini-transcribe": "2027-02-26",
  "openai/gpt-4o-transcribe": "2027-02-26",
  "openai/gpt-4o-transcribe-diarize": "2027-02-26",
  "openai/whisper-1": "2027-02-26",
  "openai/gpt-5.1": "2027-04-01",
  "openai/gpt-5.3-codex": "2027-04-01",
  "openai/gpt-5.4-nano": "2027-04-01",
  "openai/gpt-live-1": "2027-06-01",
  "openai/gpt-realtime-2": "2027-06-01",
  // https://platform.claude.com/docs/en/about-claude/model-deprecations
  "anthropic/claude-opus-4-1": "2026-08-05",
  "anthropic/claude-sonnet-4-5": "2026-11-30",
  "anthropic/claude-opus-4-5": "2027-01-22",
  // https://ai.google.dev/gemini-api/docs/deprecations, leaving out the ids Google reroutes.
  "gemini/gemini-2.5-pro-preview": "2025-12-02",
  "gemini/gemini-3.1-flash-lite-preview": "2026-05-25",
  "gemini/gemini-3.1-flash-image-preview": "2026-06-25",
  "gemini/gemini-3-pro-image-preview": "2026-06-25",
  // https://docs.mistral.ai/getting-started/models/ (deprecated and retired models)
  "mistralai/mistral-large-2407": "2025-03-30",
  "mistralai/devstral-2512": "2026-07-31",
  "mistralai/codestral-2508": "2026-12-31",
  "mistralai/mistral-large-2512": "2027-04-30",
  "mistralai/mistral-medium-3-5": "2027-04-30",
  // https://docs.doubleword.ai/inference-api/models#model-deprecations
  "doubleword/deepseek-ai/DeepSeek-V4-Pro-0813": "2026-12-21",
  "doubleword/deepseek-ai/DeepSeek-V4.1-Flash": "2026-12-21",
  "doubleword/meta-models/Muse-Glimmer-30B": "2026-12-21",
  "doubleword/meta/muse-spark-open": "2026-12-21",
  "doubleword/moonshotai/kimi-k3": "2026-12-21",
};

/**
 * Models the catalogue no longer carries, under the ids it had, with the same pages' dates. What
 * is saved on one keeps its notice. Pickers read the catalogue, so no line here offers a model.
 */
const LEFT_THE_CATALOGUE: Readonly<Record<string, { name: string; date: string }>> = {
  "openai/chatgpt-4o-latest": { name: "ChatGPT-4o", date: "2026-02-17" },
  "openai/codex-mini": { name: "Codex Mini", date: "2026-02-12" },
  "openai/gpt-3.5-turbo": { name: "GPT-3.5 Turbo", date: "2026-10-23" },
  "openai/gpt-3.5-turbo-instruct": { name: "GPT-3.5 Turbo Instruct", date: "2026-09-28" },
  "openai/gpt-4-0314": { name: "GPT-4 (0314)", date: "2026-03-26" },
  "openai/gpt-4-1106-preview": { name: "GPT-4 Turbo (1106)", date: "2026-10-23" },
  "openai/gpt-4-turbo-preview": { name: "GPT-4 Turbo Preview", date: "2026-03-26" },
  "openai/gpt-4o-audio-preview": { name: "GPT-4o Audio", date: "2026-05-07" },
  "openai/gpt-4o-mini-realtime-preview": { name: "GPT-4o-mini Realtime", date: "2026-05-07" },
  "openai/gpt-4o-mini-search-preview": { name: "GPT-4o-mini Search Preview", date: "2026-07-23" },
  "openai/gpt-4o-realtime-preview": { name: "GPT-4o Realtime", date: "2026-05-07" },
  "openai/gpt-4o-search-preview": { name: "GPT-4o Search Preview", date: "2026-07-23" },
  "openai/gpt-5-chat": { name: "GPT-5 Chat", date: "2026-07-23" },
  "openai/gpt-5-codex": { name: "GPT-5 Codex", date: "2026-07-23" },
  "openai/gpt-5.1-chat": { name: "GPT-5.1 Chat", date: "2026-07-23" },
  "anthropic/claude-3-haiku": { name: "Claude 3 Haiku", date: "2026-04-20" },
  "anthropic/claude-3-5-haiku": { name: "Claude 3.5 Haiku", date: "2026-02-19" },
  "anthropic/claude-3.5-haiku": { name: "Claude 3.5 Haiku", date: "2026-02-19" },
  "anthropic/claude-3.5-sonnet": { name: "Claude 3.5 Sonnet", date: "2025-10-28" },
  "anthropic/claude-3.7-sonnet": { name: "Claude 3.7 Sonnet", date: "2026-02-19" },
  "anthropic/claude-opus-4": { name: "Claude Opus 4", date: "2026-06-15" },
  "anthropic/claude-opus-4.1": { name: "Claude Opus 4.1", date: "2026-08-05" },
  "anthropic/claude-opus-4.5": { name: "Claude Opus 4.5", date: "2027-01-22" },
  "anthropic/claude-sonnet-4": { name: "Claude Sonnet 4", date: "2026-06-15" },
  "anthropic/claude-sonnet-4.5": { name: "Claude Sonnet 4.5", date: "2026-11-30" },
  "gemini/gemini-2.0-flash-001": { name: "Gemini 2.0 Flash", date: "2026-06-01" },
  "gemini/gemini-2.0-flash-lite-001": { name: "Gemini 2.0 Flash Lite", date: "2026-06-01" },
  "gemini/gemini-2.5-flash-image-preview": {
    name: "Gemini 2.5 Flash Image Preview",
    date: "2026-01-15",
  },
  "gemini/gemini-2.5-flash-lite-preview-09-2025": {
    name: "Gemini 2.5 Flash Lite Preview 09-2025",
    date: "2026-03-31",
  },
  "gemini/gemini-2.5-flash-preview-09-2025": {
    name: "Gemini 2.5 Flash Preview 09-2025",
    date: "2026-02-17",
  },
  "gemini/gemini-2.5-pro-preview-05-06": {
    name: "Gemini 2.5 Pro Preview 05-06",
    date: "2025-12-02",
  },
  "mistralai/devstral-small-2505": { name: "Devstral Small 2505", date: "2025-11-30" },
  "mistralai/mistral-large-2411": { name: "Mistral Large 2411", date: "2026-05-31" },
  "mistralai/pixtral-large-2411": { name: "Pixtral Large 2411", date: "2026-05-31" },
};

/** The catalogue ids with a shutdown date, for the check that each one names a catalogue model. */
export const modelIdsWithShutdownDate: readonly string[] = Object.keys(MODEL_SHUTDOWN_DATES);

/** The dated ids the catalogue dropped, for the check that it still does not carry them. */
export const modelIdsThatLeftTheCatalogue: readonly string[] = Object.keys(LEFT_THE_CATALOGUE);

const DATE_BY_MODEL_ID: ReadonlyMap<string, string> = new Map([
  ...Object.entries(MODEL_SHUTDOWN_DATES),
  ...Object.entries(LEFT_THE_CATALOGUE).map(([modelId, { date }]) => [modelId, date] as const),
]);

/** The ids the tables may know a saved model by: its own without `:batch`, then its vendor's. */
const tableIdsOf = (modelId: string): string[] => {
  const id = modelId.replace(/:batch$/, "");
  return [id, ...vendorCatalogueIdsOf(id)];
};

/** The name a model had while the catalogue carried it, or its id when it never did. */
export function formerCatalogueNameOf(modelId: string): string {
  const key = tableIdsOf(modelId).find((id) => Object.hasOwn(LEFT_THE_CATALOGUE, id));
  return (key === undefined ? undefined : LEFT_THE_CATALOGUE[key]?.name) ?? modelId;
}

/** Read through `Date`, the clock a test's fake timers control; `Temporal.Now` ignores them. */
const todayUtc = (): string =>
  Temporal.Instant.fromEpochMilliseconds(nowEpochMs()).toString().slice(0, 10);

/** Whether a model still answers at its provider, and the day it stopped when it does not. */
export type ModelShutdown = { isShutDown: false } | { isShutDown: true; date: string };

/** How long before a shutdown the product starts to say so. */
export const SHUTDOWN_NOTICE_DAYS = 30;

const dayAfter = ({ today, days }: { today: string; days: number }): string =>
  Temporal.PlainDate.from(today).add({ days }).toString();

/** Whether a model that still answers shuts down within the notice window, and on which day. */
export type UpcomingModelShutdown = { isUpcoming: false } | { isUpcoming: true; date: string };

export function upcomingModelShutdownOf({
  modelId,
  today = todayUtc(),
}: {
  modelId: string;
  today?: string;
}): UpcomingModelShutdown {
  if (modelShutdownOf({ modelId, today }).isShutDown) return { isUpcoming: false };
  const shutdown = modelShutdownOf({
    modelId,
    today: dayAfter({ today, days: SHUTDOWN_NOTICE_DAYS }),
  });
  return shutdown.isShutDown ? { isUpcoming: true, date: shutdown.date } : { isUpcoming: false };
}

export type ModelShutdownDay = { modelId: string; date: string; isShutDown: boolean };

/** Every model shut down already or within the next days, by the id a call saves, `:batch` too. */
export function modelsShutDownWithin({
  days,
  today = todayUtc(),
}: {
  days: number;
  today?: string;
}): ModelShutdownDay[] {
  const until = dayAfter({ today, days });
  return [...DATE_BY_MODEL_ID]
    .filter(([, date]) => date <= until)
    .map(([catalogueId, date]) => [providerModelIdOf(catalogueId), date] as const)
    .flatMap(([modelId, date]) =>
      [modelId, `${modelId}:batch`].map((id) => ({
        modelId: id,
        date,
        isShutDown: date <= today,
      })),
    );
}

export function modelShutdownOf({
  modelId,
  today = todayUtc(),
}: {
  modelId: string;
  today?: string;
}): ModelShutdown {
  const date = tableIdsOf(modelId).flatMap((id) => DATE_BY_MODEL_ID.get(id) ?? [])[0];
  return date !== undefined && date <= today ? { isShutDown: true, date } : { isShutDown: false };
}

export const isShutDownModel = (modelId: string): boolean =>
  modelShutdownOf({ modelId }).isShutDown;
