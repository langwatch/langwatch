import { redactSecretFragments } from "@langwatch/evaluation-contract";

import type { ChildLog } from "../channels/scenario-child.supervisor.channel.ts";

/** The longest line kept whole: a longer one is logged in pieces of this size. */
const MAX_LINE = 65_536;

/**
 * Logs one output stream of the child by whole lines, redacted: a provider error it prints can
 * quote a key, and a key split across two chunks is only matched once its line is whole.
 */
export function childLineLog({ level, log }: { level: "info" | "warn"; log: ChildLog }): {
  write: (chunk: string) => void;
  flush: () => void;
} {
  let partial = "";
  const emit = (line: string) => {
    if (line.trim()) log(level, redactSecretFragments(line.trim()));
  };
  return {
    write: (chunk) => {
      const lines = (partial + chunk).split("\n");
      partial = lines.pop() ?? "";
      lines.forEach(emit);
      if (partial.length > MAX_LINE) {
        emit(partial);
        partial = "";
      }
    },
    flush: () => {
      emit(partial);
      partial = "";
    },
  };
}
