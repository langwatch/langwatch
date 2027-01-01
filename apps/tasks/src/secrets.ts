import { configureLogger } from "@langwatch/observability";
import { storesOwner } from "@langwatch/process-stores";
import { secretLogRedactPaths } from "@langwatch/secrets";

import { loggerConfiguration } from "./logger-setup.ts";

/**
 * The connections this runner opens, read from the handles the stores already declare so the
 * two cannot drift. Resolved at the boot seam and never handed to a task as a string.
 */
export const tasksSecrets = {
  databaseUrl: storesOwner.secrets.database,
  redisUrl: storesOwner.secrets.redis,
  redisClusterEndpoints: storesOwner.secrets.redisClusterEndpoints,
} as const;

/** Loggers made from here on mask these secrets by name. */
export function maskTaskSecretsInLogs(): void {
  configureLogger({
    ...loggerConfiguration,
    redactPaths: secretLogRedactPaths(Object.values(tasksSecrets)),
  });
}
