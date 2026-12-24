/** Prints a `LoginTargetError` the way every credential refusal prints, then ends the command. */

import chalk from "chalk";

import { getOutputFormat, renderErrorAsJson } from "./errorOutput";
import type { LoginTargetError } from "./loginTarget";

/** Ends the command when the login cannot answer the target it was given. */
export function reportLoginTargetError(error: LoginTargetError): never {
  if (getOutputFormat() !== "text") {
    console.log(
      renderErrorAsJson({
        code: error.code,
        kind: error.code,
        message: [error.message, ...error.lines.map((line) => line.trim())]
          .filter(Boolean)
          .join(" "),
        httpStatus: 0,
        meta: error.meta,
        isHandled: true,
        retryable: false,
      }),
    );
  }
  console.error(chalk.red(`Error: ${error.message}`));
  for (const line of error.lines) {
    console.error(line.startsWith("  ") ? chalk.cyan(line) : chalk.gray(line));
  }
  process.exit(1);
}
