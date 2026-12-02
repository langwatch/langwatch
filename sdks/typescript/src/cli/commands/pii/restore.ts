import { PiiSession } from "@/client-sdk/services/pii";

import { commandValidationError, reportCommandError } from "../../utils/errorOutput.ts";
import type { CommandResult } from "../../utils/output.ts";
import { readMappingFile, readStdin } from "./mapping-file.ts";

/**
 * Puts the real values back into text from `--text` or stdin, using a
 * mapping file from `langwatch pii redact --mapping-out`. Runs locally: no
 * request leaves the machine. JSON input stays valid JSON. With
 * `--mapping-id`, refuses a mapping file saved under another id, as
 * `PiiSession.restore` does.
 */
export const piiRestoreCommand = async (
  options: { mapping: string; mappingId?: string; text?: string },
  io: { readInput?: () => Promise<string> } = {},
): Promise<CommandResult | void> => {
  let restoreText: (text: string) => string;
  try {
    const file = readMappingFile(options.mapping);
    const session = new PiiSession({
      mapping: file.mapping,
      mappingId: file.mappingId,
      service: { redact: () => Promise.reject(new Error("restore runs locally")) },
    });
    if (options.mappingId !== undefined) session.restore("", { mappingId: options.mappingId });
    restoreText = (text) => session.restore(text);
  } catch (error) {
    reportCommandError({ error: commandValidationError((error as Error).message) });
    process.exit(1);
  }

  const text = options.text ?? (await (io.readInput ?? readStdin)());
  const restored = restoreText(text);

  return {
    data: { text: restored },
    table: () => {
      process.stdout.write(restored.endsWith("\n") || !restored ? restored : `${restored}\n`);
    },
  };
};
