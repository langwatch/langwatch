import { redactSecretFragments } from "@langwatch/evaluation-contract";

import type { ChildLog } from "../channels/scenario-child.supervisor.channel.ts";

/** The longest line logged; the rest of a longer one is dropped up to its newline. */
const MAX_LINE = 65_536;

/** The head of an over-long line, cut before its last word so no key is logged in part. */
const headOf = (line: string): string => {
  let cut = Math.min(line.length, MAX_LINE);
  while (cut > 0 && !/\s/.test(line.charAt(cut - 1))) cut--;
  return `${line.slice(0, cut)}[line cut]`;
};

/**
 * Logs one output stream of the child by whole lines, redacted: a provider error it prints can
 * quote a key, and a key split across two chunks is only matched once its line is whole.
 */
export function childLineLog({ level, log }: { level: "info" | "warn"; log: ChildLog }): {
  write: (chunk: string) => void;
  flush: () => void;
} {
  let partial = "";
  let dropping = false;
  const emit = (line: string) => {
    if (line.trim()) log(level, redactSecretFragments(line.trim()));
  };
  return {
    write: (chunk) => {
      const lines = (partial + chunk).split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) {
        if (dropping) dropping = false;
        else emit(line);
      }
      if (dropping) partial = "";
      else if (partial.length > MAX_LINE) {
        emit(headOf(partial));
        partial = "";
        dropping = true;
      }
    },
    flush: () => {
      if (!dropping) emit(partial);
      partial = "";
      dropping = false;
    },
  };
}
