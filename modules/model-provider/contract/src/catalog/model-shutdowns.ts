import { nowInstant } from "@langwatch/time";

/**
 * The day each provider shuts a catalogue model down, from its own deprecations page, UTC. One
 * line hides a model from that provider's pickers from that day on; its price stays for old
 * traces. The same model at another provider (Bedrock, Azure) keeps its own dates.
 */
const MODEL_SHUTDOWN_DATES: Readonly<Record<string, string>> = {
  // https://developers.openai.com/api/docs/deprecations
  "openai/gpt-3.5-turbo-0613": "2024-09-13",
  "openai/gpt-3.5-turbo-16k": "2024-09-13",
  "openai/gpt-5.1-codex": "2026-07-23",
  "openai/gpt-5.1-codex-max": "2026-07-23",
  "openai/gpt-5.1-codex-mini": "2026-07-23",
  "openai/gpt-5.2-codex": "2026-07-23",
  "openai/o3-deep-research": "2026-07-23",
  "openai/o4-mini-deep-research": "2026-07-23",
  "openai/gpt-5.2-chat": "2026-08-10",
  "openai/gpt-5.3-chat": "2026-08-10",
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
};

/** The catalogue ids with a shutdown date, for the check that each one names a catalogue model. */
export const modelIdsWithShutdownDate: readonly string[] = Object.keys(MODEL_SHUTDOWN_DATES);

const todayUtc = (): string => nowInstant().toString().slice(0, 10);

/** Whether a model still answers at its provider, and the day it stopped when it does not. */
export type ModelShutdown = { isShutDown: false } | { isShutDown: true; date: string };

export function modelShutdownOf({
  modelId,
  today = todayUtc(),
}: {
  modelId: string;
  today?: string;
}): ModelShutdown {
  const id = modelId.replace(/:batch$/, "");
  const date = Object.hasOwn(MODEL_SHUTDOWN_DATES, id) ? MODEL_SHUTDOWN_DATES[id] : undefined;
  return date !== undefined && date <= today ? { isShutDown: true, date } : { isShutDown: false };
}

export const isShutDownModel = (modelId: string): boolean =>
  modelShutdownOf({ modelId }).isShutDown;
