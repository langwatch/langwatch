/**
 * The settings from the environment and the command line. The SDK acts in the API key's own
 * project; LANGWATCH_PROJECT_ID names that project in the output so a wrong key is noticed.
 */
import { join } from "node:path";

import type { RunPlan } from "./plan.ts";
import type { PromptSelector } from "./prompt.ts";
import { SIGN_UP_DECISION_PROMPT_TAG } from "./question.ts";

export type LangWatchConfig = Readonly<{ endpoint: string; apiKey: string; projectId: string }>;

/** Refuses to start without the three settings, naming the missing ones only. */
export function readConfig({ env }: { env: NodeJS.ProcessEnv }): LangWatchConfig {
  const endpoint = env.LANGWATCH_ENDPOINT?.trim().replace(/\/+$/, "") ?? "";
  const apiKey = env.LANGWATCH_API_KEY?.trim() ?? "";
  const projectId = env.LANGWATCH_PROJECT_ID?.trim() ?? "";
  const missing = Object.entries({
    LANGWATCH_ENDPOINT: endpoint,
    LANGWATCH_API_KEY: apiKey,
    LANGWATCH_PROJECT_ID: projectId,
  })
    .filter(([, value]) => value === "")
    .map(([name]) => name);
  if (missing.length > 0) throw new Error(`${missing.join(", ")} must be set`);
  return { endpoint, apiKey, projectId };
}

/** The dataset's slug from the env var the plan names, or null when it is unset or blank. */
export function datasetSlugOf({
  env,
  plan,
}: {
  env: NodeJS.ProcessEnv;
  plan: Pick<RunPlan, "datasetEnv">;
}): string | null {
  return env[plan.datasetEnv]?.trim() || null;
}

/** The slug the eval reads; refuses to run without it, naming the env var and never a value. */
export function requireDatasetSlug({
  env,
  plan,
}: {
  env: NodeJS.ProcessEnv;
  plan: Pick<RunPlan, "datasetEnv">;
}): string {
  const slug = datasetSlugOf({ env, plan });
  if (!slug) {
    throw new Error(
      `${plan.datasetEnv} must be set to the slug of the eval dataset in our LangWatch project`,
    );
  }
  return slug;
}

/** The prompt version tagged production, or the one SIGNUP_SCREENING_PROMPT_VERSION names. */
export function promptSelectorOf({ env }: { env: NodeJS.ProcessEnv }): PromptSelector {
  const value = env.SIGNUP_SCREENING_PROMPT_VERSION?.trim() ?? "";
  if (value === "") return { kind: "tag", tag: SIGN_UP_DECISION_PROMPT_TAG };
  if (!/^[1-9][0-9]*$/.test(value)) {
    throw new Error("SIGNUP_SCREENING_PROMPT_VERSION must be a whole number of at least 1");
  }
  return { kind: "version", version: Number(value) };
}

export function runPlanFileOf({ env, here }: { env: NodeJS.ProcessEnv; here: string }): string {
  return env.SIGNUP_SCREENING_RUN_PLAN?.trim() || join(here, "run-plan.json");
}

/** The one flag the eval takes; anything else is refused so a typo never runs for real. */
export function parseFlags({ argv }: { argv: readonly string[] }): { dryRun: boolean } {
  const unknown = argv.filter((arg) => arg !== "--dry-run");
  if (unknown.length > 0) throw new Error(`Unknown arguments: ${unknown.join(" ")}`);
  return { dryRun: argv.includes("--dry-run") };
}
