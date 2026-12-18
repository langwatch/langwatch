/**
 * nlpgo subprocess harness: real binary as child for HTTP/SSE tests. Cached
 * binary (go build once per job).
 */
import { type ChildProcess, execFileSync, execSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { nowInstant } from "@langwatch/time";

import {
  buildOnce,
  cachedBinaryIsUsable,
  digestGoSources,
  writeStamp,
} from "./nlpgo-binary-stamp.ts";

// nlpgo-subprocess.ts lives in packages/test-harness/src →
// up 6 = repo root.
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const NLPGO_TEST_BIN_DIR = path.join(REPO_ROOT, ".vitest-tmp");
const NLPGO_TEST_BIN = path.join(
  NLPGO_TEST_BIN_DIR,
  process.platform === "win32" ? "nlpgo-test.exe" : "nlpgo-test",
);
// Lives beside the binary so actions/cache carries the two together: the
// cached path is the whole directory, and a stamp restored without its binary
// (or vice versa) is treated as a miss.
const NLPGO_TEST_BIN_STAMP = `${NLPGO_TEST_BIN}.stamp`;

/** True when `go` is on PATH — use in `describe.skipIf(!hasGo())`. */
export function hasGo(): boolean {
  try {
    execSync("go version", { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds and caches nlpgo binary by content (not mtime which breaks CI). See
 * specs/ci/nlpgo-test-binary-reuse.feature.
 */
export function ensureNlpgoBinary({
  timeoutMs = 600_000,
  isLogged = false,
}: {
  timeoutMs?: number;
  isLogged?: boolean;
} = {}): string {
  fs.mkdirSync(NLPGO_TEST_BIN_DIR, { recursive: true });

  const watchDirs = [
    // cmd/service links every service in, so all of them are build inputs.
    path.join(REPO_ROOT, "services", "nlpgo"),
    path.join(REPO_ROOT, "services", "aigateway"),
    path.join(REPO_ROOT, "services", "langyagent"),
    path.join(REPO_ROOT, "cmd", "service"),
    path.join(REPO_ROOT, "pkg"),
    // The engine imports github.com/langwatch/langwatch/sdks/go/prompts, and
    // go.work resolves that path to ./sdks/go — so the SDK compiles
    // into this binary from the working tree, and a change there changes it.
    path.join(REPO_ROOT, "sdks", "go"),
  ];
  // The services and cmd modules' go.mod/go.sum sit outside the trees above, as
  // does go.work: a dependency bump, a `replace` retarget or a go.work edit
  // changes what compiles without touching one .go file under those trees.
  const watchFiles = [
    path.join(REPO_ROOT, "services", "go.mod"),
    path.join(REPO_ROOT, "services", "go.sum"),
    path.join(REPO_ROOT, "cmd", "go.mod"),
    path.join(REPO_ROOT, "cmd", "go.sum"),
    path.join(REPO_ROOT, "go.work"),
    path.join(REPO_ROOT, "go.work.sum"),
  ];
  // What `go list -deps -f '{{.Dir}} {{.EmbedFiles}}' ./cmd/service` embeds.
  const embedDirs = [
    path.join(REPO_ROOT, "services", "nlpgo", "app", "engine", "blocks", "codeblock"),
    path.join(REPO_ROOT, "services", "langyagent", "internal", "assets"),
  ];
  const digest = digestGoSources({ watchDirs, watchFiles, embedDirs, root: REPO_ROOT });

  buildOnce({
    lockPath: `${NLPGO_TEST_BIN}.lock`,
    timeoutMs,
    isBuilt: () =>
      cachedBinaryIsUsable({
        binaryPath: NLPGO_TEST_BIN,
        stampPath: NLPGO_TEST_BIN_STAMP,
        currentDigest: digest,
      }),
    build: () => {
      // argv array, not a shell string: REPO_ROOT may contain shell metachars
      // (CodeQL js/shell-command-injection-from-environment). Built beside the
      // binary and renamed over it, so a running test never sees half a file.
      const building = `${NLPGO_TEST_BIN}.${process.pid}.tmp`;
      execFileSync("go", ["build", "-o", building, "./cmd/service"], {
        cwd: REPO_ROOT,
        stdio: isLogged ? "inherit" : "pipe",
        timeout: timeoutMs,
      });
      fs.renameSync(building, NLPGO_TEST_BIN);
      // Stamped only after a successful build, so a failed compile is retried.
      writeStamp(NLPGO_TEST_BIN_STAMP, digest);
    },
  });
  return NLPGO_TEST_BIN;
}

export interface NlpgoSubprocess {
  /** Base URL, e.g. http://127.0.0.1:41234 */
  baseUrl: string;
  /** The spawned child process (already health-checked). */
  process: ChildProcess;
  /** SIGTERM the process group, escalate to SIGKILL after 3s. */
  stop: () => Promise<void>;
}

/**
 * A port the kernel just handed out and released. Fixed ports for these
 * suites sat in the Linux ephemeral range (32768-60999), so any outgoing
 * connection on a busy runner, or the same suite in another checkout on a
 * shared box, could already hold one and the engine died on bind.
 */
async function pickFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("could not read the port the kernel assigned"));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

/** Resolves true once /healthz answers, false as soon as the child exits first. */
async function waitForNlpgoHealth(
  child: ChildProcess,
  port: number,
  timeoutMs: number,
): Promise<boolean> {
  let exited = child.exitCode !== null || child.signalCode !== null;
  const onExit = () => {
    exited = true;
  };
  child.once("exit", onExit);
  try {
    const deadline = nowInstant().epochMilliseconds + timeoutMs;
    while (!exited && nowInstant().epochMilliseconds < deadline) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/healthz`);
        if (r.status === 200 || r.status === 503) return true;
      } catch {
        // not listening yet
      }
      await sleep(500);
    }
    if (exited) return false;
    throw new Error(
      `nlpgo did not become healthy on :${port} within ${timeoutMs}ms; ` +
        `re-run with NLPGO_TEST_LOG=1 to stream stderr.`,
    );
  } finally {
    child.off("exit", onExit);
  }
}

/**
 * Start nlpgo subprocess: builds (cached), spawns, health-checks. Caller must
 * stop() in afterAll. `env` merges over the defaults below, which leave /go
 * unguarded; pass LANGWATCH_NLP_INTERNAL_SECRET to exercise the guard.
 */
export async function startNlpgoSubprocess(opts: {
  /** Fixed port; omit it and a free one is picked, retried if the bind still loses a race. */
  port?: number;
  /** The test process's environment, read once by the caller; the child inherits it. */
  environment: Readonly<Record<string, string | undefined>>;
  env?: Record<string, string>;
  /** Build-budget for a cold `go build` (default 600s). */
  buildTimeoutMs?: number;
  /** Health-poll budget once spawned (default 30s; binary boots ~1s). */
  healthTimeoutMs?: number;
}): Promise<NlpgoSubprocess> {
  const isLogged = opts.environment.NLPGO_TEST_LOG === "1";
  const binary = ensureNlpgoBinary({ timeoutMs: opts.buildTimeoutMs ?? 600_000, isLogged });
  const attempts = opts.port === undefined ? 3 : 1;
  for (let attempt = 1; ; attempt++) {
    const port = opts.port ?? (await pickFreePort());
    const child = spawnNlpgo({ binary, port, isLogged, opts });
    if (await waitForNlpgoHealth(child, port, opts.healthTimeoutMs ?? 30_000)) {
      return runningNlpgo(child, port);
    }
    if (attempt >= attempts) {
      throw new Error(
        `nlpgo exited before it became healthy on :${port}; ` +
          `re-run with NLPGO_TEST_LOG=1 to stream stderr.`,
      );
    }
  }
}

function spawnNlpgo({
  binary,
  port,
  isLogged,
  opts,
}: {
  binary: string;
  port: number;
  isLogged: boolean;
  opts: Parameters<typeof startNlpgoSubprocess>[0];
}): ChildProcess {
  const child = spawn(binary, ["nlpgo"], {
    cwd: REPO_ROOT,
    env: {
      ...opts.environment,
      NLPGO_CHILD_BYPASS: "true",
      SERVER_ADDR: `:${port}`,
      // Blank unless a caller asks otherwise: with a secret the engine
      // requires X-LangWatch-NLP-Secret on every /go route, and the suites
      // here post to /go directly rather than through a composed channel.
      // Inheriting the developer's own value would 401 them while CI, which
      // has none, stayed green.
      LANGWATCH_NLP_INTERNAL_SECRET: "",
      ...opts.env,
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  const drain = (label: "out" | "err", chunk: Buffer) => {
    if (isLogged) {
      process.stderr.write(`[nlpgo:${label}] ${chunk.toString()}`);
    }
  };
  // Must drain BOTH pipes — an unconsumed stdout blocks the Go
  // subprocess once the ~64 KiB pipe buffer fills.
  child.stdout?.on("data", (c: Buffer) => drain("out", c));
  child.stderr?.on("data", (c: Buffer) => drain("err", c));
  child.on("exit", (code, signal) => {
    if (code !== 0 && code !== null) {
      console.error(`nlpgo exited unexpectedly: code=${code} signal=${signal}`);
    }
  });
  return child;
}

function runningNlpgo(child: ChildProcess, port: number): NlpgoSubprocess {
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    process: child,
    stop: async () => {
      if (!child.pid) return;
      const pgid = -child.pid;
      try {
        process.kill(pgid, "SIGTERM");
      } catch {
        /* group already gone */
      }
      const exited = await Promise.race([
        new Promise<boolean>((resolve) => child.once("exit", () => resolve(true))),
        sleep(3000).then(() => false),
      ]);
      if (!exited) {
        try {
          process.kill(pgid, "SIGKILL");
        } catch {
          /* best-effort */
        }
      }
    },
  };
}

export interface SSEFrame {
  type: string;
  payload?: Record<string, unknown>;
  [k: string]: unknown;
}

/** The JSON `data:` frames among complete SSE chunks; a frame that does not parse is skipped. */
function sseDataFrames(chunks: string[]): SSEFrame[] {
  const frames: SSEFrame[] = [];
  for (const chunk of chunks) {
    const line = chunk.split("\n").find((l) => l.startsWith("data: "));
    if (!line) continue;
    try {
      frames.push(JSON.parse(line.slice("data: ".length)));
    } catch {
      continue;
    }
  }
  return frames;
}

/**
 * Consumes an SSE response body from nlpgo's /go/studio/execute, returning
 * every `data:` frame (nlpgo's writeSSE writes `data: {json}\n\n`, blank-line
 * separated). Stops on a `terminalTypes` frame, stream end, or `timeoutMs`.
 */
export async function collectSSE(
  body: ReadableStream<Uint8Array> | null,
  opts: { timeoutMs?: number; terminalTypes?: string[] } = {},
): Promise<SSEFrame[]> {
  if (!body) throw new Error("collectSSE: response has no body stream");
  const terminal = new Set(opts.terminalTypes ?? ["done", "error"]);
  const timeoutMs = opts.timeoutMs ?? 30_000;

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const frames: SSEFrame[] = [];
  let sawTerminal = false;
  const deadline = nowInstant().epochMilliseconds + timeoutMs;

  try {
    while (nowInstant().epochMilliseconds < deadline && !sawTerminal) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const chunks = buf.split("\n\n");
      buf = chunks.pop() ?? "";
      const parsed = sseDataFrames(chunks);
      frames.push(...parsed);
      if (parsed.some((frame) => terminal.has(frame.type))) sawTerminal = true;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* stream already closed */
    }
  }
  return frames;
}
