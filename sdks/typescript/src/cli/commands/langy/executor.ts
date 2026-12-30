/**
 * Runs one command in the shared folder, under a non-login `bash -c` with
 * its own process group so a cancel or Ctrl-C reaches the children too. A
 * background command's output goes straight to the log file, not a pipe.
 */

import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import {
  BASH_DEFAULT_TIMEOUT_MS,
  BASH_MAX_TIMEOUT_MS,
  BASH_OUTPUT_CAP_BYTES,
  LOCAL_LOG_DIR,
  type BashOutput,
} from "../../../agent/local-control-protocol";
import { LocalCallFailure } from "./errors";
import { makeFolders, openPlain, stepsArePlain } from "./folder-files";
import { pathOutsideFolder, programOutsideFolder } from "./folder-programs";

/** How long a killed process group has to end before it is killed outright. */
const KILL_GRACE_MS = 2_000;

/**
 * The shell one command runs in. A login shell reads the developer's
 * profile files, and a broken line in one writes to stderr of every
 * command, reading as a failure of the command it did not come from.
 */
export const SHELL_ARGS = (command: string): [string, string[]] => ["bash", ["-c", command]];

/**
 * The variables a command inherits from this process, by name. Handing over
 * the whole environment would leak the developer's own keys; a command only
 * needs where its toolchain lives and how it reaches the network.
 */
export const INHERITED_ENVIRONMENT: ReadonlySet<string> = new Set([
  // The machine and the shell.
  "PATH",
  "HOME",
  "SHELL",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "TZ",
  "LANG",
  "LANGUAGE",
  "TERM",
  "COLORTERM",
  "TERM_PROGRAM",
  // The socket of the key agent, so a push over a signed connection still
  // works. It carries no key itself.
  "SSH_AUTH_SOCK",
  // Where the toolchains live.
  "HOMEBREW_PREFIX",
  "HOMEBREW_CELLAR",
  "HOMEBREW_REPOSITORY",
  "GOPATH",
  "GOROOT",
  "GOFLAGS",
  "GOPROXY",
  "PYENV_ROOT",
  "NVM_DIR",
  "NVM_BIN",
  "ASDF_DIR",
  "RBENV_ROOT",
  "SDKMAN_DIR",
  "VIRTUAL_ENV",
  "CONDA_PREFIX",
  "UV_CACHE_DIR",
  "UV_PYTHON",
  // How it reaches the network, and what it trusts.
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "all_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
]);

/** Families of variables that are inherited whatever the rest of the name is. */
export const INHERITED_ENVIRONMENT_PREFIXES: readonly string[] = ["LC_", "XDG_"];

/**
 * The name of a toolchain's own directory: `JAVA_HOME`, `PNPM_HOME`,
 * `CARGO_HOME`, `GRADLE_USER_HOME` and every other one written this way.
 */
export const INHERITED_ENVIRONMENT_SUFFIXES: readonly string[] = ["_HOME"];

/**
 * Names that never travel, whatever else matches: a family can hold a
 * secret too (`HOMEBREW_GITHUB_API_TOKEN` is both). Read last and wins.
 */
export const SECRET_ENVIRONMENT_SUFFIXES: readonly string[] = [
  "_KEY",
  "_TOKEN",
  "_SECRET",
  "_PASSWORD",
];

/** True when a command may read this variable. */
export function inheritsVariable(name: string): boolean {
  const upper = name.toUpperCase();
  for (const veto of SECRET_ENVIRONMENT_SUFFIXES) {
    if (upper.endsWith(veto)) return false;
  }
  if (INHERITED_ENVIRONMENT.has(name)) return true;
  for (const family of INHERITED_ENVIRONMENT_PREFIXES) {
    if (name.startsWith(family)) return true;
  }
  return INHERITED_ENVIRONMENT_SUFFIXES.some((family) => upper.endsWith(family));
}

/** The environment one command runs with. */
export function commandEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const kept: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (inheritsVariable(name)) kept[name] = value;
  }
  return kept;
}

/**
 * The git settings a command that ran without a card runs under: no hooks, no
 * repository git was not pointed at, no `ext::` remote and no repository in a
 * folder. Each lets an edit in the folder name a program git runs. See ADR-129.
 */
export const UNASKED_GIT_SETTINGS: readonly (readonly [string, string])[] = [
  ["core.hooksPath", "/dev/null"],
  ["safe.bareRepository", "explicit"],
  ["protocol.ext.allow", "never"],
  ["protocol.file.allow", "never"],
];

/**
 * The environment of a command: an unasked one carries `UNASKED_GIT_SETTINGS`
 * and finds its programs outside the folder.
 */
export function environmentFor({
  answered,
  root,
}: {
  answered: boolean;
  root: string;
}): NodeJS.ProcessEnv {
  const environment = commandEnvironment();
  if (answered) return environment;
  environment.PATH = pathOutsideFolder({ value: environment.PATH, root });
  environment.GIT_CONFIG_COUNT = String(UNASKED_GIT_SETTINGS.length);
  UNASKED_GIT_SETTINGS.forEach(([key, value], index) => {
    environment[`GIT_CONFIG_KEY_${index}`] = key;
    environment[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return environment;
}
/** How long git has to answer whether the folder is in a work tree before it counts as no. */
const GIT_ANSWER_TIMEOUT_MS = 2_000;

/**
 * Whether git, run as an unasked command would run it, finds a work tree in
 * `folder`: only the word `true` counts. Null when git fails, is too slow or is
 * a program of the folder.
 */
export function gitFindsWorkTree(folder: string): boolean | null {
  // The real file, read once: a link the folder changes later cannot choose what starts.
  const git = programOutsideFolder({ name: "git", root: folder });
  if (git === null) return null;
  try {
    const answer = execFileSync(git, ["rev-parse", "--is-inside-work-tree"], {
      cwd: folder,
      env: environmentFor({ answered: false, root: folder }),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: GIT_ANSWER_TIMEOUT_MS,
    });
    return answer.trim() === "true";
  } catch {
    return null;
  }
}

export interface RunningCommand {
  /** The process group leader, undefined when the spawn failed. */
  pid: number | undefined;
  /** Undefined when no log could be kept; `logNote` then says why in one line. */
  logPath: string | undefined;
  logNote?: string;
  result: Promise<BashOutput>;
  /** Kills the process group. A background command is left alone. */
  cancel: () => void;
}

export interface StartCommandInput {
  command: string;
  /** The resolved real path of the shared folder. */
  root: string;
  callId: string;
  /** Seconds, as the tool asks for them. */
  timeout?: number;
  background?: boolean;
  /** True when a person answered the card for this call; git then runs as their own does. */
  answered?: boolean;
}

/** The longest limit a command may ask for, in whole seconds. */
export const BASH_MAX_TIMEOUT_SECONDS = Math.round(BASH_MAX_TIMEOUT_MS / 1000);

/** The timeout one command runs under, in milliseconds. */
export function timeoutMsFor(seconds: number | undefined): number {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
    return BASH_DEFAULT_TIMEOUT_MS;
  }
  return Math.min(BASH_MAX_TIMEOUT_MS, Math.round(seconds * 1000));
}

const wholeSeconds = (ms: number): number => Math.max(1, Math.round(ms / 1000));

/**
 * The same limit in whole seconds, which is how the permission card names it
 * and how the timeout message reads it back. A limit under a second still
 * reads as one second, because zero would name no limit at all.
 */
export function timeoutSecondsFor(seconds: number | undefined): number {
  return wholeSeconds(timeoutMsFor(seconds));
}

/** Where one call's log file lives inside the folder. */
export function logPathFor({ root, callId }: { root: string; callId: string }): string {
  return path.join(root, LOCAL_LOG_DIR, `${callId}.log`);
}

/** A call id that is safe as a file name: letters, digits, dash and underscore. */
const PLAIN_CALL_ID = /^[A-Za-z0-9_-]{1,200}$/;

/** The line the session prints when a command runs without its log. */
export const NO_LOG_NOTE =
  "No log was kept for this command: its place in the folder goes through a link or cannot be written.";

/** The command's log, opened without following a link on the way; or why there is none. */
function openLog({
  root,
  callId,
}: {
  root: string;
  callId: string;
}): { fd: number; logPath: string } | { note: string } {
  if (!PLAIN_CALL_ID.test(callId)) return { note: NO_LOG_NOTE };
  try {
    const rootReal = fs.realpathSync.native(root);
    const place = path.join(rootReal, LOCAL_LOG_DIR, `${callId}.log`);
    makeFolders({ folder: path.dirname(place), rootReal });
    if (!stepsArePlain({ place, rootReal })) return { note: NO_LOG_NOTE };
    if (!ignoreLogFolder({ folder: path.dirname(place) })) return { note: NO_LOG_NOTE };
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND;
    return { fd: openPlain({ place, flags }), logPath: logPathFor({ root, callId }) };
  } catch {
    return { note: NO_LOG_NOTE };
  }
}

/**
 * Keeps the log folder out of git with an ignore file of its own, written once and
 * never through a link, so `.git` is left alone; false when the name holds a link or
 * anything but a plain file. The caller has checked every folder on the way.
 */
function ignoreLogFolder({ folder }: { folder: string }): boolean {
  const place = path.join(folder, ".gitignore");
  try {
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL;
    const fd = openPlain({ place, flags });
    try {
      fs.writeSync(fd, "*\n");
    } finally {
      fs.closeSync(fd);
    }
    return true;
  } catch {
    try {
      return fs.lstatSync(place).isFile();
    } catch {
      return false;
    }
  }
}

/**
 * One line of captured output as a terminal would show it: a progress
 * display rewrites the same line over carriage returns, so only the last
 * redraw is kept — the one the developer would actually see.
 */
export function collapseProgressRedraws(text: string): string {
  if (!text.includes("\r")) return text;
  return text
    .split("\n")
    .map((line) => {
      if (!line.includes("\r")) return line;
      const redraws = line.split("\r");
      for (let index = redraws.length - 1; index >= 0; index -= 1) {
        const redraw = redraws[index] ?? "";
        if (redraw.trim() !== "") return redraw;
      }
      return "";
    })
    .join("\n");
}

/** Text captured from one stream, under a budget shared with the other. */
class CappedText {
  private chunks: string[] = [];
  truncated = false;

  constructor(private readonly budget: { remaining: number }) {}

  add(chunk: Buffer): void {
    if (this.budget.remaining <= 0) {
      this.truncated = true;
      return;
    }
    const text = Buffer.from(collapseProgressRedraws(chunk.toString("utf8")));
    if (text.byteLength <= this.budget.remaining) {
      this.budget.remaining -= text.byteLength;
      this.chunks.push(text.toString("utf8"));
      return;
    }
    this.chunks.push(text.subarray(0, this.budget.remaining).toString("utf8"));
    this.budget.remaining = 0;
    this.truncated = true;
  }

  text(): string {
    return this.chunks.join("");
  }
}

const tailNote = (logPath: string | undefined): string =>
  logPath === undefined
    ? `\n[output cut at ${BASH_OUTPUT_CAP_BYTES} bytes]`
    : `\n[output cut at ${BASH_OUTPUT_CAP_BYTES} bytes. The whole log is at ${logPath}]`;

/**
 * Starts one command and returns its handle at once. The result settles when
 * the process ends, or straight away for a background command.
 */
export function startCommand({
  command,
  root,
  callId,
  timeout,
  background = false,
  answered = false,
}: StartCommandInput): RunningCommand {
  // A folder removed since the call came in is made again, so the command still starts.
  try {
    fs.mkdirSync(root, { recursive: true });
  } catch {
    // Something else holds the name: the start answers that it could not start.
  }
  const log = openLog({ root, callId });
  const startedAt = Date.now();
  const env = environmentFor({ answered, root });
  const running = startedOrFailed(() =>
    background
      ? startBackground({ command, root, log, startedAt, env })
      : startForeground({ command, root, log, startedAt, timeout, env }),
  );
  return "note" in log ? { ...running, logNote: log.note } : running;
}

/** A start that throws at once, as in a folder whose name holds a file, says it could not start. */
function startedOrFailed(start: () => RunningCommand): RunningCommand {
  try {
    return start();
  } catch (error) {
    const message = `The command could not start: ${(error as Error).message}`;
    const result = Promise.reject(new LocalCallFailure({ code: "exec_failed", message }));
    result.catch(() => undefined);
    return { pid: undefined, logPath: undefined, result, cancel: () => undefined };
  }
}

type OpenedLog = { fd: number; logPath: string } | { note: string };

/**
 * A background command owns its log file: the child writes to the descriptor
 * itself, so nothing in this process has to stay alive for the output to keep
 * arriving.
 */
function startBackground({
  command,
  root,
  log,
  startedAt,
  env,
}: {
  command: string;
  root: string;
  log: OpenedLog;
  startedAt: number;
  env: NodeJS.ProcessEnv;
}): RunningCommand {
  const logPath = "fd" in log ? log.logPath : undefined;
  let child;
  try {
    child = spawn(...SHELL_ARGS(command), {
      cwd: root,
      env,
      detached: true,
      stdio: "fd" in log ? ["ignore", log.fd, log.fd] : "ignore",
    });
  } finally {
    if ("fd" in log) fs.closeSync(log.fd);
  }
  child.unref();
  const pid = child.pid;
  // A start that fails, as in a folder that is gone, reports itself as an error event.
  const result = new Promise<BashOutput>((resolve, reject) => {
    child.once("error", (error) =>
      reject(
        new LocalCallFailure({
          code: "exec_failed",
          message: `The command could not start: ${error.message}`,
        }),
      ),
    );
    if (pid === undefined) return;
    resolve({
      exitCode: null,
      stdout: "",
      stderr: "",
      truncated: false,
      ...(logPath === undefined ? {} : { logPath }),
      pid,
      durationMs: Date.now() - startedAt,
    });
  });
  return { pid, logPath, cancel: () => killGroup(pid), result };
}

function endLog({ log, done }: { log: fs.WriteStream | null; done: () => void }): void {
  if (log === null || log.destroyed || log.writableEnded) {
    done();
    return;
  }
  log.end(done);
}

const stoppedBy = ({
  timedOut,
  cancelled,
}: {
  timedOut: boolean;
  cancelled: boolean;
}): "timeout" | "cancelled" | null => {
  if (timedOut) return "timeout";
  return cancelled ? "cancelled" : null;
};

/** What a finished command answers: its output, or why it was stopped. */
function outcomeOf({
  code,
  stopped,
  limitMs,
  logPath,
  stdout,
  stderr,
  startedAt,
}: {
  code: number | null;
  stopped: "timeout" | "cancelled" | null;
  limitMs: number;
  logPath: string | undefined;
  stdout: CappedText;
  stderr: CappedText;
  startedAt: number;
}): { output: BashOutput } | { error: LocalCallFailure } {
  if (stopped === "timeout") {
    const rest = logPath === undefined ? "" : ` The output so far is at ${logPath}.`;
    return {
      error: new LocalCallFailure({
        code: "timeout",
        message: `The command was stopped at its ${wholeSeconds(limitMs)} second limit. To give it more time, ask for it again with a larger timeout parameter, which is in seconds and may go up to ${BASH_MAX_TIMEOUT_SECONDS}.${rest}`,
      }),
    };
  }
  if (stopped === "cancelled") {
    return {
      error: new LocalCallFailure({
        code: "cancelled",
        message: "The command was stopped before it ended.",
      }),
    };
  }
  return {
    output: {
      exitCode: code,
      stdout: stdout.text() + (stdout.truncated ? tailNote(logPath) : ""),
      stderr: stderr.text() + (stderr.truncated ? tailNote(logPath) : ""),
      truncated: stdout.truncated || stderr.truncated,
      ...(logPath === undefined ? {} : { logPath }),
      durationMs: Date.now() - startedAt,
    },
  };
}

function startForeground({
  command,
  root,
  log: opened,
  startedAt,
  timeout,
  env,
}: {
  command: string;
  root: string;
  log: OpenedLog;
  startedAt: number;
  timeout?: number;
  env: NodeJS.ProcessEnv;
}): RunningCommand {
  const logPath = "fd" in opened ? opened.logPath : undefined;
  const log = "fd" in opened ? fs.createWriteStream(opened.logPath, { fd: opened.fd }) : null;
  // The log is a convenience, never the answer: the shared folder can be moved
  // or removed while a command runs, and an unhandled stream error would take
  // the whole session down. Drop the log and keep the command's own output.
  log?.on("error", () => undefined);
  const child = spawn(...SHELL_ARGS(command), {
    cwd: root,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const pid = child.pid;

  const budget = { remaining: BASH_OUTPUT_CAP_BYTES };
  const stdout = new CappedText(budget);
  const stderr = new CappedText(budget);
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout.add(chunk);
    log?.write(chunk);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr.add(chunk);
    log?.write(chunk);
  });

  let timedOut = false;
  let cancelled = false;
  const limitMs = timeoutMsFor(timeout);
  const limit = setTimeout(() => {
    timedOut = true;
    killGroup(pid);
  }, limitMs);
  limit.unref();

  const result = new Promise<BashOutput>((resolve, reject) => {
    // The log is closed before the result settles, so a caller that reads the
    // file the moment the command answers finds every line in it. A stream
    // that already failed is past closing, so the result settles at once.
    const closeLog = (then: () => void) => endLog({ log, done: then });

    child.on("error", (error) => {
      clearTimeout(limit);
      closeLog(() =>
        reject(
          new LocalCallFailure({
            code: "exec_failed",
            message: `The command could not start: ${error.message}`,
          }),
        ),
      );
    });
    child.on("close", (code) => {
      clearTimeout(limit);
      closeLog(() => onClosed(code));
    });

    const onClosed = (code: number | null) => {
      const outcome = outcomeOf({
        code,
        stopped: stoppedBy({ timedOut, cancelled }),
        limitMs,
        logPath,
        stdout,
        stderr,
        startedAt,
      });
      if ("error" in outcome) reject(outcome.error);
      else resolve(outcome.output);
    };
  });

  return {
    pid,
    logPath,
    result,
    cancel: () => {
      cancelled = true;
      killGroup(pid);
    },
  };
}

/**
 * Ends a process and everything it started. The group is addressed by the
 * negative process id, which is why every command is spawned detached: a
 * development server started through `pnpm` leaves children behind otherwise.
 */
export function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name);
    } catch {
      // The group is already gone.
      void 0;
    }
  };
  signal("SIGTERM");
  const force = setTimeout(() => signal("SIGKILL"), KILL_GRACE_MS);
  force.unref();
}
