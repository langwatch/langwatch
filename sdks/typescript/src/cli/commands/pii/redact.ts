import { PiiApiService, PiiSession, type PiiLevel } from "@/client-sdk/services/pii";

import { resolveCredentials } from "../../utils/apiKey.ts";
import { commandValidationError, reportCommandError } from "../../utils/errorOutput.ts";
import type { CommandResult } from "../../utils/output.ts";
import { type PiiMappingFile, readMappingFile, readStdin, writeMappingFile } from "./mapping-file.ts";

export interface PiiRedactOptions {
  text?: string;
  mapping?: string;
  mappingOut?: string;
  level?: string;
}

const LEVELS: readonly PiiLevel[] = ["essential", "strict"];

/**
 * Redacts text from `--text` or stdin with numbered placeholders. A mapping
 * file passed with `--mapping` sends its mapping and `mappingId` back, so the
 * numbering and the id carry across calls; `--mapping-out` writes both for
 * the next call and for `langwatch pii restore`.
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

  let mappingFile: PiiMappingFile | undefined;
  try {
    mappingFile = options.mapping ? readMappingFile(options.mapping) : undefined;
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
    mapping: mappingFile?.mapping,
    mappingId: mappingFile?.mappingId,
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
    writeMappingFile(options.mappingOut, {
      ...(session.mappingId ? { mappingId: session.mappingId } : {}),
      mapping: result.mapping,
    });
  }

  return {
    data: {
      text: redacted,
      entities: result.entities,
      ...(session.mappingId ? { mappingId: session.mappingId } : {}),
      ...(options.mappingOut ? { mappingFile: options.mappingOut } : { mapping: result.mapping }),
    },
    table: () => {
      process.stdout.write(redacted.endsWith("\n") ? redacted : `${redacted}\n`);
    },
  };
};
