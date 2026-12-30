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

/** The catalogue ids with a shutdown date, for the check that each one names a catalogue model. */
export const modelIdsWithShutdownDate: readonly string[] = Object.keys(MODEL_SHUTDOWN_DATES);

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
  return Object.entries(MODEL_SHUTDOWN_DATES)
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
  const id = modelId.replace(/:batch$/, "");
  const key = [id, ...vendorCatalogueIdsOf(id)].find((candidate) =>
    Object.hasOwn(MODEL_SHUTDOWN_DATES, candidate),
  );
  const date = key === undefined ? undefined : MODEL_SHUTDOWN_DATES[key];
  return date !== undefined && date <= today ? { isShutDown: true, date } : { isShutDown: false };
}

export const isShutDownModel = (modelId: string): boolean =>
  modelShutdownOf({ modelId }).isShutDown;
