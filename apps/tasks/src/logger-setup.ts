/**
 * Configures logging before any other module of the tasks process makes a logger: main.ts
 * imports this file first, and it imports none that makes one. A logger made earlier keeps
 * writing to stdout, where an `--json` answer goes. @see specs/upgrade/upgrade-command.feature
 */
import process from "node:process";

import { configureLogger, createLogger } from "@langwatch/observability";
import { processLoggerConfiguration } from "@langwatch/process/observability-owner";

import { processEnvironment } from "./config.ts";

/** `upgrade status|plan|steps --json` answers on stdout, so its log lines go to stderr. */
export function answersInJson(argv: readonly string[]): boolean {
  return argv[0] === "upgrade" && argv.includes("--json");
}

const { configuration, deprecations } = processLoggerConfiguration({
  environment: processEnvironment,
  serviceName: "langwatch-tasks",
});

/** secrets.ts adds the secrets' names to it: the stores that declare them make loggers too. */
export const loggerConfiguration = {
  ...configuration,
  isConsoleOnStderr: answersInJson(process.argv.slice(2)),
};
configureLogger(loggerConfiguration);
for (const deprecation of deprecations) createLogger("langwatch:tasks").warn(deprecation);
