// Optional install parts. Read from environment for shell, .env, container.

import { readEnvFile } from "../services/env-file.ts";

export type FeatureToggles = {
  // Langy assistant: ~45MB runtime (fetched once). Default ON.
  isLangyEnabled: boolean;
};

const TRUE = new Set(["1", "true", "yes", "on"]);
const FALSE = new Set(["0", "false", "no", "off"]);

// Resolve toggles from env; unrecognised values fall back to default.
function toggle({
  env,
  key,
  defaultEnabled,
}: {
  env: Record<string, string | undefined>;
  key: string;
  defaultEnabled: boolean;
}): boolean {
  const raw = env[key]?.trim().toLowerCase();
  if (raw === undefined || raw === "") return defaultEnabled;
  if (TRUE.has(raw)) return true;
  if (FALSE.has(raw)) return false;
  return defaultEnabled;
}

export const LANGY_ENV_KEY = "LANGWATCH_ENABLE_LANGY";

export function resolveFeatures(
  env: Record<string, string | undefined> = process.env,
): FeatureToggles {
  return {
    isLangyEnabled: toggle({ env, key: LANGY_ENV_KEY, defaultEnabled: true }),
  };
}

// Feature toggles as env lines for app and worker processes.
export function featureEnv(features: FeatureToggles): Record<string, string> {
  return {
    [LANGY_ENV_KEY]: String(features.isLangyEnabled),
  };
}

// Feature toggles as install experiences them: .env first, then shell env.
export function resolveEffectiveFeatures(envFilePath: string): FeatureToggles {
  return resolveFeatures({ ...readEnvFile(envFilePath), ...process.env });
}
