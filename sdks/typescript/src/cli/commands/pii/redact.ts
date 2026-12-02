import fs from "node:fs";

import { PiiApiService, PiiSession, type PiiLevel } from "@/client-sdk/services/pii";

import { resolveCredentials } from "../../utils/apiKey.ts";
import { commandValidationError, reportCommandError } from "../../utils/errorOutput.ts";
import type { CommandResult } from "../../utils/output.ts";
import { readMappingFile, readStdin } from "./mapping-file.ts";

export interface PiiRedactOptions {
  text?: string;
  mapping?: string;
  mappingOut?: string;
  level?: string;
}

const LEVELS: readonly PiiLevel[] = ["essential", "strict"];

/**
 * Redacts text from `--text` or stdin with numbered placeholders. A mapping
 * file passed with `--mapping` keeps earlier numbering; `--mapping-out`
 * writes the full mapping for `langwatch pii restore`.
 */
export const piiRedactCommand = async (
  options: PiiRedactOptions,
  io: { readInput?: () => Promise<string> } = {},
): Promise<CommandResult | void> => {
  const level = (options.level ?? "strict") as PiiLevel;
  if (!LEVELS.includes(level)) {
    reportCommandError({
      error: commandValidationError(`--level must be one of: ${LEVELS.join(", ")}`),
    });
    process.exit(1);
  }

  let mapping: Record<string, string> | undefined;
  try {
    mapping = options.mapping ? readMappingFile(options.mapping) : undefined;
  } catch (error) {
    reportCommandError({ error: commandValidationError((error as Error).message) });
    process.exit(1);
  }

  const text = options.text ?? (await (io.readInput ?? readStdin)());
  if (!text) {
    reportCommandError({
      error: commandValidationError("Pass the text with --text or on stdin."),
    });
    process.exit(1);
  }

  const credentials = await resolveCredentials();
  const session = new PiiSession({
    level,
    mapping,
    service: new PiiApiService({
      apiKey: credentials.apiKey,
      endpoint: credentials.endpoint,
      projectId: credentials.projectId,
    }),
  });

  let result;
  try {
    result = await session.redact({ texts: [text] });
  } catch (error) {
    reportCommandError({ error });
    process.exit(1);
  }

  const redacted = result.texts?.[0] ?? "";
  if (options.mappingOut) {
    fs.writeFileSync(options.mappingOut, `${JSON.stringify(result.mapping, null, 2)}\n`, {
      mode: 0o600,
    });
  }

  return {
    data: {
      text: redacted,
      entities: result.entities,
      ...(options.mappingOut ? { mappingFile: options.mappingOut } : { mapping: result.mapping }),
    },
    table: () => {
      process.stdout.write(redacted.endsWith("\n") ? redacted : `${redacted}\n`);
    },
  };
};
