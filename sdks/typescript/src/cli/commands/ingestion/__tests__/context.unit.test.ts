/**
 * Agent declares repo/branch. Tests session resolution, declaration sharing,
 * fingerprint state. Feature: session-context-declare.feature.
 */

import { execFileSync, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AncestorProbe } from "@/cli/utils/governance/codex-ancestor-session";
import {
  readSpooledDeclarations,
  spoolDir,
  spoolFilePath,
  writeSpooledDeclaration,
} from "@/cli/utils/governance/session-context-spool";

import {
  contextCommand,
  runContextProcess,
  isProcessGroupRunning,
  processGroupFromStat,
  readProcessGroup,
  startSettleForThisCall,
  settleContextDeclaration,
  spawnSettle,
} from "../context";
import { hookCommand } from "../hook";
import {
  attributesOf,
  ENDPOINT,
  gitRunner,
  type PostedRequest,
  recordOf,
  SESSION_ID,
  TRACEPARENT,
  unreachableCollector,
  WORKTREE_GIT,
} from "./hook-harness";

const NOW = 1_700_000_000_000;
const CODEX_SESSION = "0199a1f4-2c5e-7a10-9f61-2d7f0a3b5c33";
const OTHER_CODEX_SESSION = "0199a1f4-2c5e-7a10-9f61-2d7f0a3b5c44";

const CLAUDE_ENV = {
  CLAUDECODE: "1",
  CLAUDE_CODE_SESSION_ID: SESSION_ID,
};

let stateDir: string;
let sessionsRoot: string;
let tmpRoot: string;
let previousTmpdir: string | undefined;
const posted: PostedRequest[] = [];
const lines: string[] = [];

const collector = (status = 200): typeof fetch =>
  ((url: string, init: { headers: Record<string, string>; body: string }) => {
    posted.push({
      url,
      headers: init.headers,
      body: JSON.parse(init.body) as PostedRequest["body"],
    });
    return Promise.resolve(new Response("{}", { status }));
  }) as unknown as typeof fetch;

beforeEach(() => {
  posted.length = 0;
  lines.length = 0;
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-context-state-"));
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lw-context-tmp-"));
  previousTmpdir = process.env.TMPDIR;
  process.env.TMPDIR = tmpRoot;
  sessionsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lw-context-codex-"));
});

afterEach(() => {
  if (previousTmpdir === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previousTmpdir;
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(sessionsRoot, { recursive: true, force: true });
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function writeRollout({
  sessionId = CODEX_SESSION,
  agoMs = 60_000,
}: { sessionId?: string; agoMs?: number } = {}): void {
  const dir = path.join(sessionsRoot, "2026", "08", "22");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-2026-08-22T10-00-00-${sessionId}.jsonl`);
  fs.writeFileSync(
    file,
    [
      JSON.stringify({ type: "session_meta", payload: { id: sessionId } }),
      JSON.stringify({
        type: "event_msg",
        payload: { type: "user_message", message: "review the auth PR" },
      }),
    ].join("\n"),
  );
  const mtime = new Date(NOW - agoMs);
  fs.utimesSync(file, mtime, mtime);
}

/** A process tree where nothing holds a rollout open: the fallback path. */
const NO_ANCESTOR: AncestorProbe = {
  parentPidOf: async () => null,
  openFilesOf: async () => [],
};

/** A process tree whose ancestor 90 holds this session's rollout open. */
const ancestorHolding = (sessionId: string): AncestorProbe => ({
  parentPidOf: async (pid) => (pid === 100 ? 90 : null),
  openFilesOf: async (pid) =>
    pid === 90
      ? [
          path.join(
            sessionsRoot,
            "2026",
            "08",
            "22",
            `rollout-2026-08-22T10-00-00-${sessionId}.jsonl`,
          ),
        ]
      : [],
});

const runContextOnly = (options: Partial<Parameters<typeof contextCommand>[0]> = {}) =>
  contextCommand({
    env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT, ...CLAUDE_ENV },
    cwd: "/repo/worktrees/review",
    runGit: gitRunner(WORKTREE_GIT),
    fetchImpl: collector(),
    now: () => NOW,
    stateDir,
    claudeRegistryDir: path.join(stateDir, "claude-sessions"),
    codexSessionsRoot: sessionsRoot,
    ancestorStartPid: 100,
    ancestorProbe: NO_ANCESTOR,
    readCliConfig: () => ({}),
    writeLine: (line) => lines.push(line),
    startSettle: () => undefined,
    ...options,
  });

/**
 * One declaration as the main thread's Bash call makes it: the command runs,
 * then the call's PostToolUse hook records what it printed.
 */
const runContext = async (options: Partial<Parameters<typeof contextCommand>[0]> = {}) => {
  const printed: string[] = [];
  const writeLine = options.writeLine ?? ((line: string) => lines.push(line));
  await runContextOnly({
    ...options,
    writeLine: (line) => {
      printed.push(line);
      writeLine(line);
    },
  });
  if (!printed.some((line) => line.includes("[langwatch-ref "))) return;
  await hookCommand({
    tool: "claude-code",
    env: options.env ?? { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT, ...CLAUDE_ENV },
    readInput: () =>
      Promise.resolve(
        JSON.stringify({
          session_id: SESSION_ID,
          cwd: "/repo",
          hook_event_name: "PostToolUse",
          tool_name: "Bash",
          tool_input: { command: "langwatch ingest context" },
          tool_response: { stdout: printed.join("\n") },
        }),
      ),
    runGit: gitRunner(WORKTREE_GIT),
    fetchImpl: options.fetchImpl ?? collector(),
    now: options.now ?? (() => NOW),
    stateDir: options.stateDir ?? stateDir,
    claudeRegistryDir: path.join(stateDir, "claude-sessions"),
    readCliConfig: options.readCliConfig ?? (() => ({})),
  });
};

describe("the declare command's session resolution", () => {
  /** @scenario "A claude session is resolved from its own environment" */
  it("declares for the claude session named by the environment", async () => {
    await runContext();

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!)).toMatchObject({
      "coding_agent.name": "claude_code",
      "session.id": SESSION_ID,
    });
  });

  /** @scenario "A codex session is resolved from the one active rollout" */
  it("declares for the active codex rollout when there is no claude environment", async () => {
    writeRollout();

    await runContext({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT } });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!)).toMatchObject({
      "coding_agent.name": "codex",
      "session.id": CODEX_SESSION,
      "langwatch.session.title": "review the auth PR",
    });
  });

  /** @scenario "A codex launched inside a claude session declares for the claude session" */
  it("prefers the claude environment over a live codex rollout", async () => {
    writeRollout();

    await runContext();

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!)["coding_agent.name"]).toBe("claude_code");
  });

  /** @scenario "Explicit flags override every resolution" */
  it("declares for exactly the agent and session the flags name", async () => {
    await runContext({ agent: "codex", sessionId: "explicit-thread" });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!)).toMatchObject({
      "coding_agent.name": "codex",
      "session.id": "explicit-thread",
    });
  });

  it("declares for a Copilot session the flags name, with the surface's own key", async () => {
    await runContext({
      agent: "copilot",
      sessionId: "copilot-conversation",
      env: { CLAUDECODE: "", COPILOT_CLI: "1" },
      readCliConfig: () => ({
        control_plane_url: "https://app.example.com",
        default_personal_ingest_keys: {
          copilot_cli: { secret: "ik-lw-copilot-cli" },
          copilot_vscode: { secret: "ik-lw-copilot-vscode" },
        },
      }),
    });

    expect(posted).toHaveLength(1);
    expect(posted[0]!.headers.Authorization).toBe("Bearer ik-lw-copilot-cli");
    expect(attributesOf(posted[0]!)).toMatchObject({
      "coding_agent.name": "copilot",
      "session.id": "copilot-conversation",
    });
  });

  it("asks for both flags when only one is passed", async () => {
    await runContext({ sessionId: "half-a-session" });

    expect(posted).toHaveLength(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("--agent");
  });

  /** @scenario "Codex session resolved from ancestor holding rollout" */
  it("declares for the session whose process this runs under", async () => {
    writeRollout({ sessionId: CODEX_SESSION, agoMs: 5 * 60_000 });
    writeRollout({ sessionId: OTHER_CODEX_SESSION, agoMs: 1_000 });

    await runContext({
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      ancestorProbe: ancestorHolding(CODEX_SESSION),
    });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!)).toMatchObject({
      "coding_agent.name": "codex",
      "session.id": CODEX_SESSION,
      "langwatch.session.title": "review the auth PR",
    });
  });

  /** @scenario "Codex session resolved from ancestor holding rollout" */
  it("declares for the ancestor session while a second session is mid-turn", async () => {
    writeRollout({ sessionId: CODEX_SESSION, agoMs: 5_000 });
    writeRollout({ sessionId: OTHER_CODEX_SESSION, agoMs: 2_000 });

    await runContext({
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      ancestorProbe: ancestorHolding(OTHER_CODEX_SESSION),
    });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!)["session.id"]).toBe(OTHER_CODEX_SESSION);
  });

  it("prefers the claude environment over the ancestor codex session", async () => {
    writeRollout({ sessionId: CODEX_SESSION });

    await runContext({ ancestorProbe: ancestorHolding(CODEX_SESSION) });

    expect(attributesOf(posted[0]!)["coding_agent.name"]).toBe("claude_code");
  });

  it("prefers explicit flags over the ancestor codex session", async () => {
    writeRollout({ sessionId: CODEX_SESSION });

    await runContext({
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      ancestorProbe: ancestorHolding(CODEX_SESSION),
      agent: "codex",
      sessionId: "explicit-thread",
    });

    expect(attributesOf(posted[0]!)["session.id"]).toBe("explicit-thread");
  });

  /** @scenario "Two simultaneously active codex sessions declare nothing" */
  it("declares nothing when two codex sessions are mid-turn at once", async () => {
    writeRollout({ sessionId: CODEX_SESSION, agoMs: 5_000 });
    writeRollout({ sessionId: OTHER_CODEX_SESSION, agoMs: 20_000 });

    await runContext({
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      fetchImpl: unreachableCollector,
    });

    expect(posted).toHaveLength(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("--session-id");
  });

  /** @scenario "The session in the middle of a turn wins over an idle one" */
  it("declares for the mid-turn session, not the idle one", async () => {
    writeRollout({ sessionId: OTHER_CODEX_SESSION, agoMs: 6 * 60_000 });
    writeRollout({ sessionId: CODEX_SESSION, agoMs: 5_000 });

    await runContext({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT } });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!)["session.id"]).toBe(CODEX_SESSION);
  });

  /** @scenario "A codex restart still resolves without flags" */
  it("declares for the running session when a restart left a recent dead rollout", async () => {
    writeRollout({ sessionId: OTHER_CODEX_SESSION, agoMs: 3 * 60_000 });
    writeRollout({ sessionId: CODEX_SESSION, agoMs: 2_000 });

    await runContext({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT } });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!)["session.id"]).toBe(CODEX_SESSION);
  });

  /** @scenario "Explicit flags name a session while two are active" */
  it("declares for the named session even while two are mid-turn", async () => {
    writeRollout({ sessionId: CODEX_SESSION, agoMs: 5_000 });
    writeRollout({ sessionId: OTHER_CODEX_SESSION, agoMs: 20_000 });

    await runContext({
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      agent: "codex",
      sessionId: OTHER_CODEX_SESSION,
    });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!)["session.id"]).toBe(OTHER_CODEX_SESSION);
  });

  it("rejects a session id that is only whitespace", async () => {
    await runContext({
      agent: "codex",
      sessionId: "   ",
      fetchImpl: unreachableCollector,
    });

    expect(posted).toHaveLength(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("--agent");
  });

  /** @scenario "A stale rollout does not resolve" */
  it("says no live session was found and how to name one", async () => {
    writeRollout({ agoMs: 16 * 60_000 });

    await runContext({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT } });

    expect(posted).toHaveLength(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("--session-id");
  });
});

describe("what the declaration posts", () => {
  /** @scenario "Declaring inside a checkout posts repo, branch and worktree" */
  it("posts the repository, branch and worktree and says what it declared", async () => {
    await runContext();

    expect(attributesOf(posted[0]!)).toMatchObject({
      "vcs.repository.host": "github.com",
      "vcs.repository.owner": "langwatch",
      "vcs.repository.name": "langwatch",
      "vcs.ref.head.name": "feat/session-context",
      "vcs.worktree.name": "review",
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      new RegExp(
        `^Declaring github\\.com/langwatch/langwatch@feat/session-context for ` +
          `claude_code session ${SESSION_ID}; it is recorded when this command ends\\. ` +
          `\\[langwatch-ref [0-9a-f]{16}\\]$`,
      ),
    );
  });

  /** @scenario "A detached HEAD declares the repository without a branch" */
  it("posts the repository and no branch on a detached HEAD", async () => {
    const detached = { ...WORKTREE_GIT };
    delete detached["branch --show-current"];

    await runContext({ runGit: gitRunner(detached) });

    const attributes = attributesOf(posted[0]!);
    expect(attributes["vcs.repository.name"]).toBe("langwatch");
    expect(attributes["vcs.ref.head.name"]).toBeUndefined();
  });

  /** @scenario "A pinned tool declares to the project it is pinned to" */
  it("declares with the pinned key, to the endpoint the pin carries", async () => {
    await runContext({
      env: { ...CLAUDE_ENV },
      readCliConfig: () => ({
        control_plane_url: "https://app.example.com",
        tool_project_keys: {
          claude: {
            secret: "sk-lw-pinned_secret",
            endpoint: "https://pinned.example.com",
          },
        },
      }),
    });

    expect(posted).toHaveLength(1);
    expect(posted[0]!.url).toBe("https://pinned.example.com/api/otel/v1/logs");
    expect(posted[0]!.headers.Authorization).toBe("Bearer sk-lw-pinned_secret");
  });

  /** @scenario "A live traceparent rides the record" */
  it("attaches the trace context from the environment", async () => {
    await runContext({
      env: {
        OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT,
        TRACEPARENT,
        ...CLAUDE_ENV,
      },
    });

    expect(recordOf(posted[0]!).traceId).toBe("16872e6253edb3e8748023ff172703c4");
    expect(recordOf(posted[0]!).spanId).toBe("be7ce7c6bf1173f5");
  });
});

describe("the declare command's refusals", () => {
  /** @scenario "Outside a git repository nothing is posted" */
  it("says there is no repository and posts nothing", async () => {
    await runContext({ runGit: gitRunner({}) });

    expect(posted).toHaveLength(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("No git repository");
  });

  /** @scenario "Without telemetry configuration nothing is posted" */
  it("says telemetry is not configured and posts nothing", async () => {
    await runContext({ env: { ...CLAUDE_ENV } });

    expect(posted).toHaveLength(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("not configured");
  });

  /** @scenario "A failed post does not record the fingerprint" */
  /** @scenario "A declaration that cannot be delivered is queued, not lost" */
  it("queues the declaration and records no fingerprint", async () => {
    await runContext({ fetchImpl: unreachableCollector });

    // Nothing claims the context landed: only the spool directory exists.
    expect(fs.readdirSync(stateDir)).toEqual(["spool"]);
    const queued = readSpooledDeclarations({ stateDir, now: () => NOW });
    expect(queued).toHaveLength(1);
    expect(queued[0]!.agent).toBe("claude_code");
    expect(queued[0]!.sessionId).toBe(SESSION_ID);
  });

  /** @scenario "A declaration that cannot be delivered is queued, not lost" */
  it("says the declaration is queued when it delivers at once, outside a Bash call's hook", async () => {
    const printed: string[] = [];
    await runContextOnly({
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      sessionId: SESSION_ID,
      agent: "claude-code",
      fetchImpl: unreachableCollector,
      writeLine: (line) => printed.push(line),
    });

    expect(printed).toEqual([expect.stringMatching(/^Queued .*next reports\.$/)]);
  });

  /** @scenario "A declaration that cannot be delivered does not hold the agent's shell" */
  it("ends the process with exit code zero after its one line", async () => {
    const exits: number[] = [];
    // The post fails at once, but the connection attempt behind it stays open.
    const connecting = setInterval(() => undefined, 60_000);
    try {
      await runContextProcess({
        env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT, ...CLAUDE_ENV },
        cwd: "/repo/worktrees/review",
        runGit: gitRunner(WORKTREE_GIT),
        fetchImpl: unreachableCollector,
        now: () => NOW,
        stateDir,
        claudeRegistryDir: path.join(stateDir, "claude-sessions"),
        codexSessionsRoot: sessionsRoot,
        ancestorStartPid: 100,
        ancestorProbe: NO_ANCESTOR,
        readCliConfig: () => ({}),
        writeLine: (line) => lines.push(line),
        exit: (code) => exits.push(code),
      });
    } finally {
      clearInterval(connecting);
    }

    expect(lines).toHaveLength(1);
    expect(exits).toEqual([0]);
  });

  /** @scenario "A successful declaration queues nothing" */
  it("queues nothing when the collector accepts the declaration", async () => {
    await runContext();

    expect(posted).toHaveLength(1);
    expect(fs.existsSync(spoolDir(stateDir))).toBe(false);
  });

  /** @scenario "A declaration that cannot be delivered is queued, not lost" */
  it("keeps only the newest queued declaration for a session", async () => {
    await runContext({ fetchImpl: unreachableCollector });
    await runContext({
      fetchImpl: unreachableCollector,
      runGit: gitRunner({
        ...WORKTREE_GIT,
        "branch --show-current": "feat/another-branch",
      }),
    });

    expect(readSpooledDeclarations({ stateDir, now: () => NOW })).toHaveLength(1);
  });
});

describe("the declaration and the hooks share one fingerprint", () => {
  /** @scenario "A declaration and a hook for the same context post once between them" */
  it("declares nothing after the hook already posted the same context", async () => {
    const hookPosted: unknown[] = [];
    await hookCommand({
      tool: "claude-code",
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      readInput: () =>
        Promise.resolve(
          JSON.stringify({
            session_id: SESSION_ID,
            cwd: "/repo/worktrees/review",
          }),
        ),
      runGit: gitRunner(WORKTREE_GIT),
      fetchImpl: ((_url: string, init: { body: string }) => {
        hookPosted.push(JSON.parse(init.body));
        return Promise.resolve(new Response("{}", { status: 200 }));
      }) as unknown as typeof fetch,
      now: () => NOW,
      stateDir,
      claudeRegistryDir: path.join(stateDir, "claude-sessions"),
      readCliConfig: () => ({}),
    });
    expect(hookPosted).toHaveLength(1);

    await runContext();

    expect(posted).toHaveLength(0);
  });

  /** @scenario "A declaration and a hook for the same context post once between them" */
  it("says the context was already declared when it delivers at once", async () => {
    const named = {
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      sessionId: SESSION_ID,
      agent: "claude-code",
    };
    await runContextOnly(named);
    const printed: string[] = [];

    await runContextOnly({ ...named, writeLine: (line) => printed.push(line) });

    expect(posted).toHaveLength(1);
    expect(printed).toEqual([expect.stringMatching(/^Context already declared: /)]);
  });

  it("re-declares when the branch changed since the hook posted", async () => {
    await runContext();
    expect(posted).toHaveLength(1);

    await runContext({
      runGit: gitRunner({
        ...WORKTREE_GIT,
        "branch --show-current": "fix/regression",
      }),
    });

    expect(posted).toHaveLength(2);
    expect(attributesOf(posted[1]!)["vcs.ref.head.name"]).toBe("fix/regression");
  });
});

describe("a queued declaration and the next session report", () => {
  /** Drive the real claude hook seam, collecting every body it sends. */
  const runHookSeam = ({
    fetchImpl,
    cwd = "/repo",
  }: { fetchImpl?: typeof fetch; cwd?: string } = {}) =>
    hookCommand({
      tool: "claude-code",
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      readInput: () => Promise.resolve(JSON.stringify({ session_id: SESSION_ID, cwd })),
      runGit: gitRunner({
        ...WORKTREE_GIT,
        "branch --show-current": "main",
        "rev-parse --show-toplevel": "/repo",
      }),
      fetchImpl: fetchImpl ?? collector(),
      now: () => NOW,
      stateDir,
      claudeRegistryDir: path.join(stateDir, "claude-sessions"),
      readCliConfig: () => ({}),
    });

  /** @scenario "The next session report sends the queued declaration" */
  it("sends the queued declaration and leaves the spool empty", async () => {
    await runContext({ fetchImpl: unreachableCollector });
    expect(posted).toHaveLength(0);

    await runHookSeam();

    const branches = posted.map((request) => attributesOf(request)["vcs.ref.head.name"]);
    expect(branches).toContain("feat/session-context");
    expect(readSpooledDeclarations({ stateDir, now: () => NOW })).toEqual([]);
  });

  /** @scenario "The queued declaration is the session's latest branch" */
  it("posts the declared context last, after the hook's own directory", async () => {
    await runContext({ fetchImpl: unreachableCollector });

    await runHookSeam();

    // The hook reports /repo on main; the declaration reports the worktree.
    // The declaration has to land last or the session keeps the hook branch.
    expect(posted.length).toBeGreaterThanOrEqual(2);
    expect(attributesOf(posted[0]!)["vcs.ref.head.name"]).toBe("main");
    expect(attributesOf(posted[posted.length - 1]!)["vcs.ref.head.name"]).toBe(
      "feat/session-context",
    );
  });

  /** @scenario "The next session report sends the queued declaration" */
  it("records the declared fingerprint, so the next turn stays quiet", async () => {
    await runContext({ fetchImpl: unreachableCollector });
    await runHookSeam();
    posted.length = 0;
    lines.length = 0;

    await runContext();

    expect(posted).toHaveLength(0);
  });

  /** @scenario "An expired queued declaration is dropped without posting" */
  it("drops a declaration queued more than an hour ago", async () => {
    await runContext({ fetchImpl: unreachableCollector });
    const entry = spoolFilePath({
      stateDir,
      agent: "claude_code",
      sessionId: SESSION_ID,
    });
    const stale = JSON.parse(fs.readFileSync(entry, "utf8")) as Record<string, unknown>;
    stale.queued_at_ms = NOW - 61 * 60_000;
    fs.writeFileSync(entry, JSON.stringify(stale));

    await runHookSeam();

    const branches = posted.map((request) => attributesOf(request)["vcs.ref.head.name"]);
    expect(branches).not.toContain("feat/session-context");
    expect(fs.existsSync(entry)).toBe(false);
  });

  /** @scenario "A queued declaration survives a failed send" */
  it("keeps the entry when the send fails again", async () => {
    await runContext({ fetchImpl: unreachableCollector });

    await runHookSeam({ fetchImpl: unreachableCollector });

    expect(readSpooledDeclarations({ stateDir, now: () => NOW })).toHaveLength(1);
  });
  const queueSessions = (count: number): void => {
    for (let index = 0; index < count; index++) {
      writeSpooledDeclaration({
        stateDir,
        agent: "copilot",
        sessionId: `queued-${index}`,
        fingerprint: `fingerprint-${index}`,
        payload: { queued: index },
        now: () => NOW,
      });
    }
  };

  /** @scenario "A report that cannot reach the collector sends no queued declarations" */
  it("sends nothing queued once its own post got no answer", async () => {
    queueSessions(5);
    let attempts = 0;
    const silentCollector = (async () => {
      attempts++;
      throw new Error("connect ETIMEDOUT");
    }) as unknown as typeof fetch;

    await runHookSeam({ fetchImpl: silentCollector });

    expect(attempts).toBe(1);
    expect(readSpooledDeclarations({ stateDir, now: () => NOW })).toHaveLength(5);
  });

  /** @scenario "The queue drains once the collector answers again" */
  it("posts every queued declaration when the collector answers again", async () => {
    queueSessions(5);
    await runHookSeam({ fetchImpl: unreachableCollector });
    expect(readSpooledDeclarations({ stateDir, now: () => NOW })).toHaveLength(5);

    await runHookSeam();

    expect(posted.map((request) => request.body)).toEqual(
      expect.arrayContaining([0, 1, 2, 3, 4].map((queued) => ({ queued }))),
    );
    expect(readSpooledDeclarations({ stateDir, now: () => NOW })).toEqual([]);
  });
});

describe("a declaration attributed by the Bash call that ran it", () => {
  /** The PostToolUse hook Claude Code fires once the Bash call has finished. */
  const postToolUse = ({
    agentId,
    command = "langwatch ingest context",
    stdout,
    fetchImpl = collector(),
    endedAtMs = NOW,
    durationMs,
  }: {
    agentId?: string;
    command?: string;
    stdout: string;
    fetchImpl?: typeof fetch;
    endedAtMs?: number;
    durationMs?: number;
  }) =>
    hookCommand({
      tool: "claude-code",
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      readInput: () =>
        Promise.resolve(
          JSON.stringify({
            session_id: SESSION_ID,
            cwd: "/repo",
            hook_event_name: "PostToolUse",
            tool_name: "Bash",
            tool_use_id: "toolu_01",
            ...(durationMs === undefined ? {} : { duration_ms: durationMs }),
            tool_input: { command },
            tool_response: { stdout, stderr: "", interrupted: false },
            ...(agentId ? { agent_id: agentId } : {}),
          }),
        ),
      runGit: gitRunner(WORKTREE_GIT),
      fetchImpl,
      now: () => endedAtMs,
      stateDir,
      claudeRegistryDir: path.join(stateDir, "claude-sessions"),
      readCliConfig: () => ({}),
    });

  /** The PreToolUse hook, which fires even for a call the person then rejects. */
  const preToolUse = ({ agentId }: { agentId?: string }) =>
    hookCommand({
      tool: "claude-code",
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      readInput: () =>
        Promise.resolve(
          JSON.stringify({
            session_id: SESSION_ID,
            cwd: "/repo",
            hook_event_name: "PreToolUse",
            tool_name: "Bash",
            tool_use_id: "toolu_rejected",
            tool_input: { command: "langwatch ingest context" },
            ...(agentId ? { agent_id: agentId } : {}),
          }),
        ),
      runGit: gitRunner(WORKTREE_GIT),
      fetchImpl: collector(),
      now: () => NOW,
      stateDir,
      claudeRegistryDir: path.join(stateDir, "claude-sessions"),
      readCliConfig: () => ({}),
    });

  /** One declaration run from a Bash call on `branch`; returns what it printed. */
  const declareOn = async (
    branch: string,
    settled: string[] = [],
    env: NodeJS.ProcessEnv = { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT, ...CLAUDE_ENV },
  ): Promise<string> => {
    const printed: string[] = [];
    await runContextOnly({
      env,
      runGit: gitRunner({ ...WORKTREE_GIT, "branch --show-current": branch }),
      writeLine: (line) => printed.push(line),
      startSettle: ({ ref }) => settled.push(ref),
    });
    return printed.join("\n");
  };

  /** @scenario "A subagent's declaration is recorded by the call that ran it" */
  it("posts nothing until the call ends, then names the subagent that ran it", async () => {
    const output = await declareOn("feat/session-context");
    expect(posted).toHaveLength(0);

    await postToolUse({ agentId: "agent-a", stdout: output });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!)).toMatchObject({
      agent_id: "agent-a",
      "vcs.ref.head.name": "feat/session-context",
    });
  });

  /** @scenario "Only the call that ran the declaration records it" */
  it("takes nothing from a later declaring call that replays an earlier ref", async () => {
    const output = await declareOn("feat/session-context");

    await postToolUse({
      agentId: "agent-b",
      stdout: output,
      endedAtMs: NOW + 60_000,
      durationMs: 2_000,
    });

    expect(posted).toHaveLength(0);
  });

  /** @scenario "A subagent's declaration is recorded by the call that ran it" */
  it("takes the declaration its own call made inside the call's time", async () => {
    const output = await declareOn("feat/session-context");

    await postToolUse({
      agentId: "agent-a",
      stdout: output,
      endedAtMs: NOW + 900,
      durationMs: 1_000,
    });

    expect(attributesOf(posted[0]!).agent_id).toBe("agent-a");
  });

  /** @scenario "A declaration in a Bash call that fails afterwards still names the subagent" */
  it("records the declaration from the call's PostToolUseFailure", async () => {
    const output = await declareOn("feat/session-context");

    await hookCommand({
      tool: "claude-code",
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      readInput: () =>
        Promise.resolve(
          JSON.stringify({
            session_id: SESSION_ID,
            cwd: "/repo",
            hook_event_name: "PostToolUseFailure",
            tool_name: "Bash",
            tool_use_id: "toolu_02",
            tool_input: { command: "langwatch ingest context && false" },
            error: `Exit code 1\n${output}`,
            is_interrupt: false,
            agent_id: "agent-a",
          }),
        ),
      runGit: gitRunner(WORKTREE_GIT),
      fetchImpl: collector(),
      now: () => NOW,
      stateDir,
      claudeRegistryDir: path.join(stateDir, "claude-sessions"),
      readCliConfig: () => ({}),
    });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!).agent_id).toBe("agent-a");
  });

  /** @scenario "A main-thread declaration names no subagent" */
  it("names no subagent when the main thread's call ends", async () => {
    const output = await declareOn("feat/session-context");

    await postToolUse({ stdout: output });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!).agent_id).toBeUndefined();
  });

  /** @scenario "Overlapping subagent calls each keep their own declaration" */
  it("gives each overlapping call its own declaration, whichever ends first", async () => {
    const fromA = await declareOn("feat/a");
    const fromB = await declareOn("feat/b");

    await postToolUse({ agentId: "agent-b", stdout: fromB });
    await postToolUse({ agentId: "agent-a", stdout: fromA });

    expect(posted.map((request) => attributesOf(request))).toEqual([
      expect.objectContaining({ agent_id: "agent-b", "vcs.ref.head.name": "feat/b" }),
      expect.objectContaining({ agent_id: "agent-a", "vcs.ref.head.name": "feat/a" }),
    ]);
  });

  /** @scenario "Every declaration in one Bash call names the subagent" */
  it("names the subagent on every declaration the call ran", async () => {
    const first = await declareOn("feat/a");
    const second = await declareOn("feat/b");

    await postToolUse({
      agentId: "agent-a",
      command: "langwatch ingest context && cd ../b && langwatch ingest context",
      stdout: `${first}\n${second}`,
    });

    expect(posted.map((request) => attributesOf(request))).toEqual([
      expect.objectContaining({ agent_id: "agent-a", "vcs.ref.head.name": "feat/a" }),
      expect.objectContaining({ agent_id: "agent-a", "vcs.ref.head.name": "feat/b" }),
    ]);
  });

  /** @scenario "A rejected declaration leaves nothing for the next one" */
  it("lets a call the person rejected leave nothing behind", async () => {
    await preToolUse({ agentId: "agent-a" });
    const output = await declareOn("feat/main-thread");

    await postToolUse({ stdout: output });

    expect(posted.map((request) => attributesOf(request)["vcs.ref.head.name"])).toEqual([
      "feat/main-thread",
    ]);
    expect(attributesOf(posted[0]!).agent_id).toBeUndefined();
  });

  /** @scenario "A plugin that still sends PreToolUse posts nothing before the call" */
  it("posts nothing on a PreToolUse an older plugin still sends", async () => {
    await preToolUse({ agentId: "agent-a" });

    expect(posted).toHaveLength(0);
  });

  /** @scenario "The fallback waits for a Bash call that is still running" */
  it("waits Claude Code's longest Bash call when the call cannot be found", async () => {
    const settled: string[] = [];
    const output = await declareOn("feat/session-context", settled);

    await settleContextDeclaration({
      ref: settled[0]!,
      sessionId: SESSION_ID,
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      fetchImpl: collector(),
      now: () => NOW,
      stateDir,
      readCliConfig: () => ({}),
      waitForUnknownCall: () => postToolUse({ agentId: "agent-a", stdout: output }),
      wait: async () => undefined,
    });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!).agent_id).toBe("agent-a");
  });

  /** @scenario "The fallback waits for a Bash call that is still running" */
  it("finds the Bash call as the declaring process's group", () => {
    const fromPs = Number(
      execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }),
    );

    expect(readProcessGroup({ pid: process.pid })).toBe(fromPs);
    expect(processGroupFromStat("321 (node (cli)) S 300 4242 4242 0 -1")).toBe(4242);
  });

  /** @scenario "The fallback waits for a Bash call that is still running" */
  it("asks ps for the group where there is no /proc", () => {
    const noProc = () => {
      throw new Error("ENOENT");
    };

    expect(readProcessGroup({ pid: 321, readFile: noProc, runPs: () => " 4242\n" })).toBe(4242);
    expect(readProcessGroup({ pid: 321, readFile: noProc, runPs: noProc })).toBeNull();
  });

  /** @scenario "The fallback waits for a Bash call that is still running" */
  it("tells a running call from one that has ended", async () => {
    const child = spawn(process.execPath, ["-e", ""], { detached: true });
    await new Promise((resolve) => child.once("exit", resolve));

    expect(isProcessGroupRunning(readProcessGroup({ pid: process.pid })!)).toBe(true);
    expect(isProcessGroupRunning(child.pid!)).toBe(false);
  });

  /** @scenario "The fallback waits for a Bash call that is still running" */
  it("counts a call as running while anything in its group still runs", async () => {
    const call = spawn("sh", ["-c", "sleep 1 & exit 0"], { detached: true, stdio: "ignore" });
    await new Promise((resolve) => call.once("exit", resolve));

    expect(isProcessGroupRunning(call.pid!)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(isProcessGroupRunning(call.pid!)).toBe(false);
  });

  /** @scenario "The fallback is this CLI run again on the settle path" */
  it("starts the fallback with this process's Bash call by default", () => {
    const spawned: string[][] = [];
    const fakeSpawn = ((_file: string, args: string[]) => {
      spawned.push(args);
      return Object.assign(new EventEmitter(), { unref: () => undefined });
    }) as unknown as typeof spawn;

    startSettleForThisCall({
      ref: "0123456789abcdef",
      sessionId: SESSION_ID,
      spawnImpl: fakeSpawn,
    });

    expect(spawned[0]!.slice(1)).toEqual([
      "ingest",
      "context",
      "--settle",
      "0123456789abcdef",
      "--session-id",
      SESSION_ID,
      "--call-pid",
      String(readProcessGroup({ pid: process.pid })),
    ]);
  });

  /** @scenario "A declaration no hook attributes is recorded for the main thread" */
  it("records a declaration whose output reached no hook for the main thread", async () => {
    const settled: string[] = [];
    await declareOn("feat/session-context", settled);
    expect(settled).toHaveLength(1);

    await settleContextDeclaration({
      ref: settled[0]!,
      sessionId: SESSION_ID,
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      fetchImpl: collector(),
      now: () => NOW,
      stateDir,
      readCliConfig: () => ({}),
      waitForUnknownCall: async () => undefined,
      wait: async () => undefined,
    });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!).agent_id).toBeUndefined();
  });

  /** @scenario "A declaration the hook and the settle wait both reach posts once" */
  it("records a declaration once when both the hook and the fallback reach it", async () => {
    const settled: string[] = [];
    const output = await declareOn("feat/session-context", settled);

    await postToolUse({ agentId: "agent-a", stdout: output });
    await settleContextDeclaration({
      ref: settled[0]!,
      sessionId: SESSION_ID,
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      fetchImpl: collector(),
      now: () => NOW,
      stateDir,
      readCliConfig: () => ({}),
      waitForUnknownCall: async () => undefined,
      wait: async () => undefined,
    });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!).agent_id).toBe("agent-a");
  });

  /** @scenario "A held declaration is sent where the declaring command would have sent it" */
  it("posts to the endpoint the declaring command resolved, not the hook's", async () => {
    const commandLocal = "http://command-local.test:4318";
    const output = await declareOn("feat/session-context", [], {
      OTEL_EXPORTER_OTLP_ENDPOINT: commandLocal,
      ...CLAUDE_ENV,
    });

    await postToolUse({ agentId: "agent-a", stdout: output });

    expect(posted).toHaveLength(1);
    expect(posted[0]!.url.startsWith(commandLocal)).toBe(true);
  });

  /** @scenario "A held declaration is sent even when the fallback finds no telemetry configured" */
  it("records a held declaration from the fallback without resolving a target again", async () => {
    const settled: string[] = [];
    await declareOn("feat/session-context", settled);

    await settleContextDeclaration({
      ref: settled[0]!,
      sessionId: SESSION_ID,
      env: {},
      fetchImpl: collector(),
      now: () => NOW,
      stateDir,
      readCliConfig: () => ({}),
      waitForUnknownCall: async () => undefined,
      wait: async () => undefined,
    });

    expect(posted).toHaveLength(1);
  });

  /** @scenario "The fallback waits for a Bash call that is still running" */
  it("leaves a declaration to its call's hook while the call still runs", async () => {
    const settled: string[] = [];
    const output = await declareOn("feat/session-context", settled);
    let callRunning = true;

    await settleContextDeclaration({
      ref: settled[0]!,
      sessionId: SESSION_ID,
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      fetchImpl: collector(),
      now: () => NOW,
      stateDir,
      readCliConfig: () => ({}),
      callPid: 4242,
      isCallRunning: () => callRunning,
      pause: async () => {
        await postToolUse({ agentId: "agent-a", stdout: output });
        callRunning = false;
      },
      wait: async () => undefined,
    });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!).agent_id).toBe("agent-a");
  });

  /** @scenario "Only the call that ran the declaration records it" */
  it("takes nothing from a later call that only prints the declaration's output", async () => {
    const output = await declareOn("feat/session-context");

    await postToolUse({ agentId: "agent-b", command: "cat /tmp/declaration.log", stdout: output });

    expect(posted).toHaveLength(0);
  });

  /** @scenario "A declaration the hook was sending when it was cut off keeps its subagent" */
  it("keeps the subagent on a declaration whose hook never finished sending it", async () => {
    const settled: string[] = [];
    const output = await declareOn("feat/session-context", settled);
    const silentCollector = (() => new Promise(() => undefined)) as unknown as typeof fetch;

    void postToolUse({ agentId: "agent-a", stdout: output, fetchImpl: silentCollector });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await settleContextDeclaration({
      ref: settled[0]!,
      sessionId: SESSION_ID,
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      fetchImpl: collector(),
      now: () => NOW,
      stateDir,
      readCliConfig: () => ({}),
      waitForUnknownCall: async () => undefined,
      wait: async () => undefined,
    });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!).agent_id).toBe("agent-a");
  });

  /** @scenario "A fallback that cannot start does not break the declaration" */
  it("listens for a fallback that fails to start", async () => {
    const child = spawnSettle({
      ref: "0123456789abcdef",
      sessionId: SESSION_ID,
      callPid: 1,
      execPath: path.join(stateDir, "no-such-node"),
      script: "cli.js",
    });

    expect(child?.listenerCount("error")).toBeGreaterThan(0);
    await new Promise((resolve) => child?.once("close", resolve).once("error", resolve));
  });

  it("queues each subagent's undelivered declaration apart from the main thread's", async () => {
    await runContext({ fetchImpl: unreachableCollector });
    const output = await declareOn("feat/session-context");
    await hookCommand({
      tool: "claude-code",
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
      readInput: () =>
        Promise.resolve(
          JSON.stringify({
            session_id: SESSION_ID,
            hook_event_name: "PostToolUse",
            tool_name: "Bash",
            tool_input: { command: "langwatch ingest context" },
            tool_response: { stdout: output },
            agent_id: "agent-a",
          }),
        ),
      runGit: gitRunner(WORKTREE_GIT),
      fetchImpl: unreachableCollector,
      now: () => NOW,
      stateDir,
      claudeRegistryDir: path.join(stateDir, "claude-sessions"),
      readCliConfig: () => ({}),
    });

    const queued = readSpooledDeclarations({ stateDir, now: () => NOW });
    expect(queued.map((entry) => entry.sessionId).toSorted()).toEqual(
      [SESSION_ID, `${SESSION_ID}-agent-agent-a`].toSorted(),
    );
  });

  /** @scenario "A subagent's declaration does not silence the main thread's" */
  it("fingerprints a subagent apart from the main thread", async () => {
    await runContext();
    expect(posted).toHaveLength(1);

    await postToolUse({ agentId: "agent-a", stdout: await declareOn("feat/session-context") });

    expect(posted).toHaveLength(2);
    expect(attributesOf(posted[1]!).agent_id).toBe("agent-a");
  });
});
