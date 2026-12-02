import { restore } from "@/client-sdk/services/pii";

import { commandValidationError, reportCommandError } from "../../utils/errorOutput.ts";
import type { CommandResult } from "../../utils/output.ts";
import { readMappingFile, readStdin } from "./mapping-file.ts";

/**
 * Puts the real values back into text from `--text` or stdin, using a
 * mapping file from `langwatch pii redact --mapping-out`. Runs locally: no
 * request leaves the machine. JSON input stays valid JSON.
 */
export const piiRestoreCommand = async (
  options: { mapping: string; text?: string },
  io: { readInput?: () => Promise<string> } = {},
): Promise<CommandResult | void> => {
  let mapping: Record<string, string>;
  try {
    mapping = readMappingFile(options.mapping);
  } catch (error) {
    reportCommandError({ error: commandValidationError((error as Error).message) });
    process.exit(1);
  }

  const text = options.text ?? (await (io.readInput ?? readStdin)());
  const restored = restore(text, mapping);

  return {
    data: { text: restored },
    table: () => {
      process.stdout.write(restored.endsWith("\n") || !restored ? restored : `${restored}\n`);
    },
  };
};
