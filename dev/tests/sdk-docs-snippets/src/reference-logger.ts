// Snippets from docs/integration/typescript/reference.mdx (ConsoleLogger, NoOpLogger)
import { logger } from "langwatch";

import { check } from "./harness.ts";

const consoleLogger = new logger.ConsoleLogger({ level: "info", prefix: "MyApp" });
consoleLogger.info("Application started");

const noOpLogger = new logger.NoOpLogger();
noOpLogger.info("This is discarded");

check(
  "ConsoleLogger and NoOpLogger construct",
  consoleLogger !== undefined && noOpLogger !== undefined,
);
