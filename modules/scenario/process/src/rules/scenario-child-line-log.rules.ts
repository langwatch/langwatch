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

type LineLog = {
  level: "info" | "warn";
  log: ChildLog;
  /** Tells the child's answer from its logs: it quotes the conversation, so only its length. */
  isResult?: (line: string) => boolean;
};

function logLine({ level, log, isResult, line }: LineLog & { line: string }): void {
  if (isResult?.(line)) log(level, "Child process wrote its result", { length: line.length });
  else if (line.trim()) log(level, redactSecretFragments(line.trim()));
}

/** An answer too long to hold is not told from another JSON line, so neither shows its head. */
function logHead({ line, ...stream }: LineLog & { line: string }): void {
  if (stream.isResult && line.trimStart().startsWith("{")) return;
  logLine({ level: stream.level, log: stream.log, line: headOf(line) });
}

/**
 * Logs one output stream of the child by whole lines, redacted: a provider error it prints can
 * quote a key, and a key split across two chunks is only matched once its line is whole.
 */
export function childLineLog(stream: LineLog): {
  write: (chunk: string) => void;
  flush: () => void;
} {
  let partial = "";
  let dropping = false;
  return {
    write: (chunk) => {
      const lines = (partial + chunk).split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) {
        if (dropping) dropping = false;
        else logLine({ ...stream, line });
      }
      if (dropping) partial = "";
      else if (partial.length > MAX_LINE) {
        logHead({ ...stream, line: partial });
        partial = "";
        dropping = true;
      }
    },
    flush: () => {
      if (!dropping) logLine({ ...stream, line: partial });
      partial = "";
      dropping = false;
    },
  };
}
