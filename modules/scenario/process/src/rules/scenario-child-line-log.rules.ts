import { redactSecretFragments } from "@langwatch/evaluation-contract";
import { z } from "zod";

import type { ChildLog } from "../channels/scenario-child.supervisor.channel.ts";

/** The longest line held; a longer one is logged by its length at its newline. */
const MAX_LINE = 65_536;

/** A line of our own JSON logger, which keeps free text out of what it writes. */
const ownLogLineSchema = z.object({ name: z.string().startsWith("langwatch:") });

/** A call site of a stack: a function's name and a place in a file. */
const STACK_FRAME = /^\s+at (?:.{1,200} \()?\S{1,500}:\d+:\d+\)?$/;
/** How Node starts an error it prints: its type, then its code. */
const PRINTED_ERROR = /^(?:Uncaught )?([A-Z]\w{0,60}Error|Error)(?: \[([\w.-]{1,64})\])?:/;

type LineLog = {
  level: "info" | "warn";
  log: ChildLog;
  /** Tells the child's answer from the other lines it writes. */
  isResult?: (line: string) => boolean;
};

function isOwnLogLine(line: string): boolean {
  if (!line.startsWith("{")) return false;
  try {
    return ownLogLineSchema.validate(JSON.parse(line));
  } catch {
    return false;
  }
}

function logLine({ level, log, isResult, line }: LineLog & { line: string }): void {
  const text = line.trim();
  if (text === "") return;
  if (isResult?.(line)) log(level, "Child process wrote its result", { length: line.length });
  else if (isOwnLogLine(text)) log(level, redactSecretFragments(text));
  else if (STACK_FRAME.test(line)) log(level, line.trimEnd());
  else log(level, "Child process wrote a line", { length: line.length, ...printedErrorOf(text) });
}

function printedErrorOf(text: string): { errorType?: string; errorCode?: string } {
  const [, errorType, errorCode] = PRINTED_ERROR.exec(text) ?? [];
  return { ...(errorType ? { errorType } : {}), ...(errorCode ? { errorCode } : {}) };
}

/**
 * Logs one output stream of the child by whole lines. Only our own log lines and call sites are
 * logged as text, redacted: any other line can quote the run, so its length is logged.
 */
export function childLineLog(stream: LineLog): {
  write: (chunk: string) => void;
  flush: () => void;
} {
  let partial = "";
  /** The length of the over-long line being dropped; 0 while there is none. */
  let dropped = 0;
  const endLine = (line: string): void => {
    if (dropped === 0) logLine({ ...stream, line });
    else stream.log(stream.level, "Child process wrote a line", { length: dropped + line.length });
    dropped = 0;
  };
  return {
    write: (chunk) => {
      const lines = (partial + chunk).split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) endLine(line);
      if (dropped === 0 && partial.length <= MAX_LINE) return;
      dropped += partial.length;
      partial = "";
    },
    flush: () => {
      endLine(partial);
      partial = "";
    },
  };
}
