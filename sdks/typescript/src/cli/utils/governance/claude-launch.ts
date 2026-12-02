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

/** Reads one process's command line, or null when it cannot. */
export type ProcessArgsReader = (pid: number) => string[] | null;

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
  const args = readArgs(pid);
  if (args === null || args.length === 0) return PLAIN_LAUNCH;
  return parseClaudeLaunchArgs(args);
}

/** Claude options whose value is the next argument, as tools running claude helpers pass them. */
const VALUE_OPTIONS = new Set(["--model", "--output-format", "--resume", "-r", "--settings"]);

/**
 * The launcher words and the options in front of claude's first bare argument, from a
 * command line split on spaces. A prompt's words can look like flags, so they and
 * everything after them are dropped.
 */
export function leadingOptions(words: readonly string[]): string[] {
  let index = 0;
  while (index < words.length && isLauncherWord(words[index]!)) index++;
  const kept = words.slice(0, index);
  while (index < words.length && words[index]!.startsWith("-")) {
    const word = words[index]!;
    kept.push(word);
    index++;
    if (VALUE_OPTIONS.has(word) && index < words.length) kept.push(words[index++]!);
  }
  return kept;
}

/** A path or the bare name of the program that runs claude. */
function isLauncherWord(word: string): boolean {
  return !word.startsWith("-") && (word.includes("/") || ["claude", "node", "bun"].includes(word));
}

/**
 * A process's command line. Linux keeps it NUL-separated under /proc, exact.
 * macOS has no /proc, so `ps` prints it joined by spaces: split back on them,
 * which keeps every flag and session id whole (neither holds a space).
 */
export function readProcessArgs(pid: number): string[] | null {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  if (process.platform === "linux") {
    try {
      const raw = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      return raw.split("\0").filter((part) => part !== "");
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
    return line === "" ? null : leadingOptions(line.split(/\s+/));
  } catch {
    return null;
  }
}
