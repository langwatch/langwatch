/**
 * Configures logging before any other module of the child makes a logger: main.ts imports this
 * file first, and it imports none that makes one. A logger made earlier would write to stdout
 * from a worker thread. @see specs/scenarios/child-execution-contract.feature
 */
import { configureLogger, createLogger } from "@langwatch/observability";
import { processLoggerConfiguration } from "@langwatch/process/observability-owner";

import { scenarioChildEnvironmentSource } from "./config.ts";

const { configuration, deprecations } = processLoggerConfiguration({
  environment: scenarioChildEnvironmentSource,
  serviceName: "langwatch-scenario-child",
});
// The answer to the parent is a line on stdout too, and it can be longer than a pipe holds.
configureLogger({ ...configuration, isStdoutShared: true });

const logger = createLogger("langwatch:scenarios:child");
for (const deprecation of deprecations) logger.warn(deprecation);
