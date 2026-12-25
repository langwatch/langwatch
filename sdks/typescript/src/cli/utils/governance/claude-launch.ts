/**
 * How claude was started, from its command line: `--no-session-persistence` is a
 * tool's own job, `--fork-session --resume <id>` continues session <id>.
 * Spec: specs/ai-governance/cli-wrappers/session-context-hook.feature
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** What the command line says about the session. */
export interface ClaudeLaunch {
  /** Started with `--no-session-persistence`: a tool's own job, not a conversation. */
  isHelper: boolean;
  /** The session this one was forked from, when the command line names it. */
  forkedFrom: string | null;
}

/**
 * One process's command line, or null when it cannot be read. `exact` is false when
 * argument boundaries were lost (macOS `ps`): any argument may hold spaces.
 */
export type ProcessArgs = Readonly<{ args: string[]; exact: boolean }>;

/** Reads one process's command line. */
export type ProcessArgsReader = (pid: number) => ProcessArgs | null;

const PLAIN_LAUNCH: ClaudeLaunch = { isHelper: false, forkedFrom: null };

/** A session id as claude spells one: no whitespace, no leading dash. */
const SESSION_ID = /^[^\s-][^\s]{0,127}$/;

/**
 * Parse claude's flags. Only the options before a lone `--` count: what
 * follows it is the prompt, and a prompt may mention any flag.
 */
export function parseClaudeLaunchArgs(args: readonly string[]): ClaudeLaunch {
  const end = args.indexOf("--");
  const options = end === -1 ? args : args.slice(0, end);
  const forks = options.includes("--fork-session");
  return {
    isHelper: options.includes("--no-session-persistence"),
    forkedFrom: forks ? resumedSessionOf(options) : null,
  };
}

/** The session `--resume <id>`, `-r <id>` or `--resume=<id>` names, the last one winning. */
function resumedSessionOf(options: readonly string[]): string | null {
  let resumed: string | null = null;
  options.forEach((arg, index) => {
    const value = resumeValueAt(options, index, arg);
    if (value !== undefined && SESSION_ID.test(value)) resumed = value;
  });
  return resumed;
}

function resumeValueAt(options: readonly string[], index: number, arg: string): string | undefined {
  if (arg === "--resume" || arg === "-r") return options[index + 1];
  if (arg.startsWith("--resume=")) return arg.slice("--resume=".length);
  return undefined;
}

/**
 * The launch of the claude process with this pid. A command line that cannot
 * be read is a plain launch: marking a real session as a helper would hide it.
 */
export function readClaudeLaunch({
  pid,
  readArgs = readProcessArgs,
}: {
  pid: number | null;
  readArgs?: ProcessArgsReader;
}): ClaudeLaunch {
  if (pid === null) return PLAIN_LAUNCH;
  const read = readArgs(pid);
  if (read === null || read.args.length === 0) return PLAIN_LAUNCH;
  const launch = parseClaudeLaunchArgs(read.args);
  // A split value or prompt can hold a flag-looking word. Without exact boundaries
  // only the fork link is kept: a wrong link nests a row, a wrong mark hides one.
  return read.exact ? launch : { isHelper: false, forkedFrom: launch.forkedFrom };
}

/**
 * A process's command line. Linux keeps it NUL-separated under /proc, exact.
 * macOS has no /proc, so `ps` prints it joined by spaces and the split is inexact.
 */
export function readProcessArgs(pid: number): ProcessArgs | null {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  if (process.platform === "linux") {
    try {
      const raw = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      return { args: raw.split("\0").filter((part) => part !== ""), exact: true };
    } catch {
      return null;
    }
  }
  if (process.platform === "win32") return null;
  try {
    const joined = execFileSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 1_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const line = joined.trim();
    return line === "" ? null : { args: line.split(/\s+/), exact: false };
  } catch {
    return null;
  }
}
