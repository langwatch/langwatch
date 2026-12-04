import { restore } from "@/client-sdk/services/pii";

import { commandValidationError, reportCommandError } from "../../utils/errorOutput.ts";
import type { CommandResult } from "../../utils/output.ts";
import { readMappingFile, readStdin } from "./mapping-file.ts";

/**
 * Puts the real values back into text from `--text` or stdin with a `pii redact --mapping-out`
 * file. Runs locally; JSON input stays valid JSON. `--mapping-id` refuses a file saved under
 * another id, as `PiiSession.restore` does.
 */
export const piiRestoreCommand = async (
  options: { mapping: string; mappingId?: string; text?: string },
  io: { readInput?: () => Promise<string> } = {},
): Promise<CommandResult | void> => {
  let mapping: Record<string, string>;
  try {
    const file = readMappingFile(options.mapping);
    if (options.mappingId !== undefined && options.mappingId !== file.mappingId) {
      throw new Error(
        `The mapping file ${options.mapping} was saved under another mappingId, not ${options.mappingId}`,
      );
    }
    mapping = file.mapping;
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
