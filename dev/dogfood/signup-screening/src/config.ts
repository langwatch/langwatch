/**
 * The settings from the environment and the command line. The SDK acts in the API key's own
 * project; LANGWATCH_PROJECT_ID names that project in the output so a wrong key is noticed.
 */
import { join } from "node:path";

import type { RunPlan } from "./plan.ts";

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

/** The private dataset's slug from the env var the plan names, or null when it is unset. */
export function privateDatasetSlugOf({
  env,
  plan,
}: {
  env: NodeJS.ProcessEnv;
  plan: Pick<RunPlan, "privateDatasetEnv" | "syntheticDataset">;
}): string | null {
  const slug = env[plan.privateDatasetEnv]?.trim();
  if (!slug) return null;
  if (slug === plan.syntheticDataset) {
    throw new Error(
      `${plan.privateDatasetEnv} names the synthetic dataset; the sync owns that one and would overwrite it`,
    );
  }
  return slug;
}

export function runPlanFileOf({ env, here }: { env: NodeJS.ProcessEnv; here: string }): string {
  return env.SIGNUP_SCREENING_RUN_PLAN?.trim() || join(here, "run-plan.json");
}

/** The one flag both commands take; anything else is refused so a typo never runs for real. */
export function parseFlags({ argv }: { argv: readonly string[] }): { dryRun: boolean } {
  const unknown = argv.filter((arg) => arg !== "--dry-run");
  if (unknown.length > 0) throw new Error(`Unknown arguments: ${unknown.join(" ")}`);
  return { dryRun: argv.includes("--dry-run") };
}
