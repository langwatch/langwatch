import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TurnEventMapper } from "../events.js";
import {
  BASH_TOOL_NAME,
  CODE_ACCESS_TOOL_NAME,
  isLangwatchCliCommand,
  LOCAL_TOOL_NAMES,
  CALL_LOST_PUSHBACK,
  OFFLINE_PUSHBACK,
  SANDBOX_FILE_TOOL_NAMES,
  activeToolsFor,
  createLocalWorkspaceExtension,
  ranInFolder,
  readCodeAccess,
  renderWorkspaceFacts,
  CALL_MAX_WAIT_MS,
} from "./local-workspace.js";
import { createTurnContext, type TurnContext } from "./turn-context.js";

type RegisteredTool = {
  name: string;
  label: string;
  description: string;
  parameters: { properties: Record<string, unknown>; required?: string[] };
  execute: (
    toolCallId: string,
    params: unknown,
    signal?: AbortSignal,
  ) => Promise<{ content: { type: string; text: string }[] }>;
};

/** A sandbox directory of its own for each extension under test. */
function sandboxDir(): string {
  return mkdtempSync(join(tmpdir(), "langy-sandbox-"));
}

function registeredTools(turnContext: TurnContext = turnInFlight()): Map<string, RegisteredTool> {
  const tools = new Map<string, RegisteredTool>();
  const pi = {
    registerTool: (tool: RegisteredTool) => tools.set(tool.name, tool),
    on: () => undefined,
  };
  const extension = createLocalWorkspaceExtension({
    turnContext,
    sandboxCwd: sandboxDir(),
  }) as {
    factory: (pi: ExtensionAPI) => void;
  };
  extension.factory(pi as unknown as ExtensionAPI);
  return tools;
}

/** The holder as the runner leaves it while a turn runs. */
function turnInFlight(turnId = "turn_1"): TurnContext {
  const context = createTurnContext();
  context.turnId = turnId;
  return context;
}

function textOf(result: { content: { type: string; text: string }[] }): string {
  return result.content.map((part) => part.text).join("");
}

/** One fake app: the answers each request gets, in order, per path prefix. */
function fakeApp(routes: Record<string, unknown[]>) {
  const calls: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: Record<string, unknown> | undefined;
  }[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push({
      url,
      method: init.method ?? "GET",
      headers: init.headers as Record<string, string>,
      body:
        typeof init.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined,
    });
    const queue = routes[path];
    if (!queue || queue.length === 0) throw new Error(`no fake answer for ${path}`);
    // A macrotask between answers, so a polling loop cannot starve the timers
    // the test itself runs on.
    await new Promise((resolve) => setTimeout(resolve, 1));
    const body = queue.length === 1 ? queue[0] : queue.shift();
    return {
      ok: true,
      status: 200,
      json: async () => body,
    } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

process.env.LANGWATCH_ENDPOINT = "http://app.test";
process.env.LANGWATCH_API_KEY = "sk-lw-session-key";
process.env.LANGY_CONVERSATION_ID = "langyconv_1";

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * A fake pi that records the turn-start handler, the registered tools and
 * the active tool set.
 */
function piWithActiveTools(active: string[], sandboxCwd = sandboxDir()) {
  let onTurnStart: (() => Promise<void>) | undefined;
  const tools = new Map<string, RegisteredTool>();
  const pi = {
    registerTool: (tool: RegisteredTool) => tools.set(tool.name, tool),
    on: (event: string, handler: () => Promise<void>) => {
      if (event === "before_agent_start") onTurnStart = handler;
    },
    getActiveTools: () => [...active],
    setActiveTools: (names: string[]) => {
      active.splice(0, active.length, ...names);
    },
  };
  const extension = createLocalWorkspaceExtension({
    turnContext: turnInFlight(),
    sandboxCwd,
  }) as {
    factory: (pi: ExtensionAPI) => void;
  };
  extension.factory(pi as unknown as ExtensionAPI);
  if (!onTurnStart) throw new Error("the extension did not register a turn-start handler");
  return { active, tools, startTurn: onTurnStart };
}

/** A `langwatch` executable of its own on the PATH, so the CLI path is observable. */
function fakeLangwatchOnPath(): { dir: string; restore: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "langy-cli-"));
  const script = join(dir, "langwatch");
  writeFileSync(script, '#!/bin/sh\necho "cli ok: $*"\n');
  chmodSync(script, 0o755);
  const previous = process.env.PATH ?? "";
  process.env.PATH = `${dir}:${previous}`;
  return {
    dir,
    restore: () => {
      process.env.PATH = previous;
    },
  };
}

describe("the shell the model gets while a folder is connected", () => {
  /** @scenario "The shell runs in the folder while it is connected, and the CLI still runs here" */
  it("runs a command on the user's machine through local_bash, permission flow and all", async () => {
    const { calls } = fakeApp({
      "/api/langy/local/workspace": [
        { connected: true, workspace: { root: "/home/dev/acme", name: "acme" } },
      ],
      "/api/langy/local/calls": [{ callId: "call_9" }],
      "/api/langy/local/calls/call_9": [
        { callId: "call_9", state: "done", ok: true, text: "On branch main" },
      ],
    });
    const { tools, startTurn } = piWithActiveTools([...EVERY_TOOL]);
    await startTurn();

    const result = await tools.get(BASH_TOOL_NAME)!.execute("t9", {
      command: "git status --short",
      timeout: 30,
    });

    expect(textOf(result)).toBe("On branch main");
    const posted = calls.find((call) => call.url.endsWith("/api/langy/local/calls"));
    expect(posted?.body).toEqual({
      conversationId: "langyconv_1",
      turnId: "turn_1",
      toolCallId: "t9",
      tool: "local_bash",
      params: { command: "git status --short", timeout: 30 },
    });
    expect(ranInFolder(result)).toBe(true);
  });

  /** @scenario "A push or gh command in the shared folder never raises the GitHub install card" */
  it("marks a delegated command as run in the folder, so the GitHub gate stands down on it", async () => {
    const { calls } = fakeApp({
      "/api/langy/local/workspace": [
        { connected: true, workspace: { root: "/home/dev/acme", name: "acme" } },
      ],
      "/api/langy/local/calls": [{ callId: "call_12" }],
      "/api/langy/local/calls/call_12": [
        { callId: "call_12", state: "done", ok: true, text: "branch pushed" },
      ],
    });
    const { tools, startTurn } = piWithActiveTools([...EVERY_TOOL]);
    await startTurn();

    const result = await tools.get(BASH_TOOL_NAME)!.execute("t12", {
      command: "git push -u origin HEAD && gh pr create --fill",
    });

    expect(textOf(result)).toBe("branch pushed");
    expect(calls.some((call) => call.url.endsWith("/api/langy/local/calls"))).toBe(true);
    expect((result as { details?: unknown }).details).toEqual({ local: true });
    const mapper = new TurnEventMapper("turn_1");
    mapper.map({ type: "tool_execution_start", toolCallId: "t12", toolName: "bash", args: {} });
    const [end] = mapper.map({
      type: "tool_execution_end",
      toolCallId: "t12",
      toolName: "bash",
      isError: false,
      result,
    });
    expect(end).toMatchObject({ type: "tool_end", name: "bash", local: true });
  });

  /** @scenario "The shell runs in the folder while it is connected, and the CLI still runs here" */
  it("still runs a langwatch command in the sandbox, where the CLI has this conversation's login", async () => {
    const cli = fakeLangwatchOnPath();
    try {
      const { calls } = fakeApp({
        "/api/langy/local/workspace": [
          { connected: true, workspace: { root: "/home/dev/acme", name: "acme" } },
        ],
      });
      const { tools, startTurn } = piWithActiveTools([...EVERY_TOOL]);
      await startTurn();

      const result = await tools.get(BASH_TOOL_NAME)!.execute("t10", {
        command: "langwatch scenario list --format json",
      });

      expect(textOf(result)).toContain("cli ok: scenario list --format json");
      expect(calls.some((call) => call.url.endsWith("/api/langy/local/calls"))).toBe(false);
      expect(ranInFolder(result)).toBe(false);
    } finally {
      cli.restore();
    }
  });

  /** @scenario "The shell runs in the folder while it is connected, and the CLI still runs here" */
  it("is the sandbox shell when no folder is connected", async () => {
    const { calls } = fakeApp({ "/api/langy/local/workspace": [{ connected: false }] });
    const sandbox = sandboxDir();
    const { tools, startTurn } = piWithActiveTools([...EVERY_TOOL], sandbox);
    await startTurn();

    const result = await tools.get(BASH_TOOL_NAME)!.execute("t11", { command: "pwd" });

    expect(textOf(result)).toContain(sandbox.split("/").at(-1)!);
    expect(calls.some((call) => call.url.endsWith("/api/langy/local/calls"))).toBe(false);
    expect(ranInFolder(result)).toBe(false);
  });

  /** @scenario "The shell runs in the folder while it is connected, and the CLI still runs here" */
  it("tells a langwatch invocation from the rest of the shell", () => {
    expect(isLangwatchCliCommand("langwatch agent list --format json")).toBe(true);
    expect(isLangwatchCliCommand("  LANGWATCH_ENDPOINT=http://x langwatch docs a/b")).toBe(true);
    expect(isLangwatchCliCommand("npx langwatch@latest onboarding state")).toBe(true);
    expect(isLangwatchCliCommand("langwatch trace search | head")).toBe(true);
    expect(isLangwatchCliCommand("git status && ls")).toBe(false);
    expect(isLangwatchCliCommand("uv run uvicorn app.main:app")).toBe(false);
    expect(isLangwatchCliCommand("cat langwatch.md")).toBe(false);
  });
});

const EVERY_TOOL = [
  "read",
  "bash",
  "edit",
  "write",
  "grep",
  "find",
  "ls",
  "todowrite",
  "question",
  "say",
  CODE_ACCESS_TOOL_NAME,
  ...LOCAL_TOOL_NAMES,
];

describe("the sandbox file tools while a folder is connected", () => {
  /** @scenario "The sandbox file tools are withdrawn while a folder is connected" */
  it("withdraws read, edit, write, grep, find and ls at the start of a turn, and keeps bash and the local tools", async () => {
    fakeApp({
      "/api/langy/local/workspace": [
        { connected: true, workspace: { root: "/home/dev/acme", name: "acme" } },
      ],
    });
    const { active, startTurn } = piWithActiveTools([...EVERY_TOOL]);

    await startTurn();

    for (const name of SANDBOX_FILE_TOOL_NAMES) expect(active).not.toContain(name);
    expect(active).toContain("bash");
    for (const name of LOCAL_TOOL_NAMES) expect(active).toContain(name);
    expect(active).toContain("question");
    expect(active).toContain(CODE_ACCESS_TOOL_NAME);
  });

  /** @scenario "The sandbox file tools are withdrawn while a folder is connected" */
  it("puts them back at the start of a turn once no folder is connected", async () => {
    fakeApp({ "/api/langy/local/workspace": [{ connected: false }] });
    const { active, startTurn } = piWithActiveTools(
      EVERY_TOOL.filter((name) => !(SANDBOX_FILE_TOOL_NAMES as readonly string[]).includes(name)),
    );

    await startTurn();

    for (const name of SANDBOX_FILE_TOOL_NAMES) expect(active).toContain(name);
    expect(new Set(active)).toEqual(new Set(EVERY_TOOL));
  });

  /** @scenario "The sandbox file tools are withdrawn while a folder is connected" */
  it("keeps the sandbox tools when the app cannot say whether a folder is connected", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("connection refused");
    });
    vi.stubGlobal("fetch", fetchMock);
    const { active, startTurn } = piWithActiveTools([...EVERY_TOOL]);

    await startTurn();

    expect(new Set(active)).toEqual(new Set(EVERY_TOOL));
  });

  /** @scenario "The sandbox file tools are withdrawn while a folder is connected" */
  it("changes only the sandbox file tools, whatever else the set holds", () => {
    expect(
      activeToolsFor({ connected: true, active: ["read", "bash", "local_read", "skill"] }),
    ).toEqual(["bash", "local_read", "skill"]);
    expect(activeToolsFor({ connected: false, active: ["bash", "local_read", "ls"] })).toEqual([
      "bash",
      "local_read",
      "ls",
      "read",
      "edit",
      "write",
      "grep",
      "find",
    ]);
  });
});

describe("the folder facts code_access renders", () => {
  const folder = {
    root: "/Users/dev/acme-app",
    name: "acme-app",
    os: "darwin",
    nodeVersion: "v22.14.0",
    ghAuthenticated: true,
    packageManager: "pnpm",
  };

  describe("when the folder is a repository", () => {
    it("names the branch, the remote and the dirty flag", () => {
      const text = renderWorkspaceFacts({
        ...folder,
        gitRepository: true,
        gitBranch: "main",
        gitRemote: "git@github.com:acme/acme-app.git",
        gitDirty: false,
      });
      expect(text).toContain("git branch: main");
      expect(text).toContain("git remote: git@github.com:acme/acme-app.git");
      expect(text).toContain("uncommitted changes: no");
      expect(text).not.toContain("not a repository");
    });
  });

  describe("when uv manages the folder", () => {
    /** @scenario "A folder uv manages names uv as its package manager" */
    it("names uv as the package manager, the first rung of the install ladder", () => {
      const text = renderWorkspaceFacts({ ...folder, packageManager: "uv" });
      expect(text).toContain("package manager: uv");
    });
  });

  describe("when the folder is not a repository", () => {
    /** @scenario "A folder that is not a repository says so in its facts" */
    it("says so in one line and leaves out the branch, remote and dirty lines", () => {
      const text = renderWorkspaceFacts({ ...folder, gitRepository: false });
      expect(text).toContain("git: not a repository");
      expect(text).not.toContain("git branch:");
      expect(text).not.toContain("git remote:");
      expect(text).not.toContain("uncommitted changes:");
      expect(text).toContain("package manager: pnpm");
    });
  });

  describe("when the repository has no remote", () => {
    /** @scenario "A repository with no remote branches from the local default" */
    it("says the remote is none, which is what sends the skill to a branch with no start point", () => {
      const text = renderWorkspaceFacts({
        ...folder,
        gitRepository: true,
        gitBranch: "main",
        gitDirty: false,
      });
      expect(text).toContain("git branch: main");
      expect(text).toContain("git remote: none");
      expect(text).not.toContain("not a repository");
    });
  });

  describe("when the command line could not run git", () => {
    it("keeps the unknown lines rather than calling the folder a non-repository", () => {
      const text = renderWorkspaceFacts(folder);
      expect(text).toContain("git branch: unknown");
      expect(text).toContain("git remote: none");
      expect(text).toContain("uncommitted changes: unknown");
      expect(text).not.toContain("not a repository");
    });
  });
});

/** One app whose workspace read says "not found" a given number of times first. */
function appWithLaggingProjection(notFoundReads: number) {
  let workspaceReads = 0;
  const fetchMock = vi.fn(async (url: string) => {
    const path = new URL(url).pathname;
    if (path === "/api/langy/local/workspace") {
      workspaceReads += 1;
      if (workspaceReads <= notFoundReads) {
        return {
          ok: false,
          status: 404,
          json: async () => ({ error: { code: "langy_conversation_not_found" } }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          connected: false,
          codeAccessPreference: null,
          github: { installed: false },
        }),
      };
    }
    if (path === "/api/langy/local/requests") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          request: { id: "req_1", expiresAt: "2026-09-03T10:00:00.000Z" },
          command: "npx langwatch@latest langy --share-control",
        }),
      };
    }
    throw new Error(`no fake answer for ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, workspaceReads: () => workspaceReads };
}

describe("the local workspace tools", () => {
  describe("given the extension is registered", () => {
    /** @scenario "The worker carries one local tool for each built-in it mirrors" */
    it("carries one local tool for each built-in, with the built-in's parameters", () => {
      const tools = registeredTools();

      // Plus the shell under its standard name, which this extension owns.
      expect([...tools.keys()].toSorted()).toEqual(
        [BASH_TOOL_NAME, CODE_ACCESS_TOOL_NAME, ...LOCAL_TOOL_NAMES].toSorted(),
      );

      const parameterNames = (name: string) =>
        Object.keys(tools.get(name)!.parameters.properties).toSorted();
      expect(parameterNames("local_read")).toEqual(["limit", "offset", "path"]);
      expect(parameterNames("local_write")).toEqual(["content", "path"]);
      expect(parameterNames("local_edit")).toEqual(["edits", "path"]);
      expect(parameterNames("local_bash")).toEqual(["background", "command", "timeout"]);
      expect(parameterNames("local_grep")).toEqual([
        "context",
        "glob",
        "ignoreCase",
        "limit",
        "literal",
        "path",
        "pattern",
      ]);
      expect(parameterNames("local_find")).toEqual(["limit", "path", "pattern"]);
      expect(parameterNames("local_ls")).toEqual(["limit", "path"]);
      expect(parameterNames("local_langwatch_env")).toEqual(["path"]);
      // The quiet third way out is opt-in: a skill with a fallback for it
      // passes `offer_describe`, an ordinary ask leaves it off.
      expect(parameterNames(CODE_ACCESS_TOOL_NAME)).toEqual(["offer_describe", "reason"]);

      for (const name of LOCAL_TOOL_NAMES) {
        expect(tools.get(name)!.description).toContain("on the user's machine");
      }
      expect(tools.get("local_bash")!.description).toContain("permission");
    });
  });

  describe("when the folder answers the call", () => {
    /** @scenario "A local call travels to the CLI and its result comes back" */
    it("posts the call, polls until done and returns the result", async () => {
      const { calls } = fakeApp({
        "/api/langy/local/calls": [{ callId: "call_1" }],
        "/api/langy/local/calls/call_1": [
          { callId: "call_1", state: "running" },
          { callId: "call_1", state: "done", ok: true, text: "src\npackage.json" },
        ],
      });

      const result = await registeredTools().get("local_ls")!.execute("t1", { path: "." });

      expect(textOf(result)).toBe("src\npackage.json");
      expect(calls[0]?.method).toBe("POST");
      expect(calls[0]?.url).toBe("http://app.test/api/langy/local/calls");
      expect(calls[0]?.headers["X-Auth-Token"]).toBe("sk-lw-session-key");
      expect(calls[0]?.body).toEqual({
        conversationId: "langyconv_1",
        turnId: "turn_1",
        toolCallId: "t1",
        tool: "local_ls",
        params: { path: "." },
      });
      expect(calls[1]?.url).toBe("http://app.test/api/langy/local/calls/call_1");
      expect(calls).toHaveLength(3);
    });
  });

  describe("when a command writes more than the cap", () => {
    /** @scenario "Command output is capped and the rest is on disk" */
    it("renders the exit code, the output and the log path", async () => {
      fakeApp({
        "/api/langy/local/calls": [{ callId: "call_2" }],
        "/api/langy/local/calls/call_2": [
          {
            callId: "call_2",
            state: "done",
            ok: true,
            output: {
              exitCode: 1,
              stdout: "the first part",
              stderr: "a warning",
              truncated: true,
              logPath: "/repo/.langwatch/langy-logs/call_2.log",
              durationMs: 1200,
            },
          },
        ],
      });

      const text = textOf(
        await registeredTools().get("local_bash")!.execute("t2", { command: "pnpm test" }),
      );

      expect(text).toContain("exit code: 1");
      expect(text).toContain("the first part");
      expect(text).toContain("a warning");
      expect(text).toContain("cut at the size limit");
      expect(text).toContain("/repo/.langwatch/langy-logs/call_2.log");
    });

    /** @scenario "A background command returns at once with its process and log" */
    it("names the process and the log of a background command", async () => {
      fakeApp({
        "/api/langy/local/calls": [{ callId: "call_3" }],
        "/api/langy/local/calls/call_3": [
          {
            callId: "call_3",
            state: "done",
            ok: true,
            output: {
              exitCode: null,
              stdout: "",
              stderr: "",
              truncated: false,
              pid: 4242,
              logPath: "/repo/.langwatch/langy-logs/call_3.log",
              durationMs: 12,
            },
          },
        ],
      });

      const text = textOf(
        await registeredTools()
          .get("local_bash")!
          .execute("t3", { command: "pnpm dev", background: true }),
      );

      expect(text).toContain("4242");
      expect(text).toContain("/repo/.langwatch/langy-logs/call_3.log");
    });
  });

  describe("when the machine refuses the call", () => {
    it("gives the model the code and the message unchanged", async () => {
      fakeApp({
        "/api/langy/local/calls": [{ callId: "call_4" }],
        "/api/langy/local/calls/call_4": [
          {
            callId: "call_4",
            state: "done",
            ok: false,
            error: {
              code: "path_refused",
              message: "only paths inside /Users/dev/acme-app are allowed",
            },
          },
        ],
      });

      await expect(
        registeredTools().get("local_read")!.execute("t4", { path: "/etc/passwd" }),
      ).rejects.toThrow("path_refused: only paths inside /Users/dev/acme-app are allowed");
    });
  });

  describe("when no folder is connected", () => {
    /** @scenario "A local call without a folder gets a pushback, not an error" */
    it("returns the pushback that names the code access step", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () => ({ ok: false, status: 404, json: async () => ({}) }) as unknown as Response,
        ),
      );

      const text = textOf(await registeredTools().get("local_ls")!.execute("t5", { path: "." }));

      expect(text).toBe(OFFLINE_PUSHBACK);
      expect(text).toContain("langy --share-control");
      expect(text).not.toContain("Error");
    });
  });

  describe("when the app lost the call and the folder is still connected", () => {
    /** @scenario "A lost call is not reported to Langy as a folder that went away" */
    it("tells Langy the call was lost and to run the command again", async () => {
      const workspace = {
        connected: true,
        codeAccessPreference: null,
        github: { installed: false },
        workspace: { root: "/Users/dev/acme-app", name: "acme-app", os: "darwin" },
      };
      const fetchMock = vi.fn(async (url: string) => {
        const path = new URL(url).pathname;
        if (path === "/api/langy/local/calls") {
          return { ok: true, status: 200, json: async () => ({ callId: "call_lost" }) };
        }
        if (path === "/api/langy/local/workspace") {
          return { ok: true, status: 200, json: async () => workspace };
        }
        // The envelope is gone: every poll answers "not found".
        return { ok: false, status: 404, json: async () => ({}) };
      });
      vi.stubGlobal("fetch", fetchMock);

      const text = textOf(
        await registeredTools().get("local_bash")!.execute("t_lost", { command: "pnpm test" }),
      );

      expect(text).toBe(CALL_LOST_PUSHBACK);
      expect(text).toContain("Run the same command one more time");
      expect(text).not.toContain("not connected any more");
      expect(text).not.toContain("langy --share-control");
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).includes("/api/langy/local/workspace")),
      ).toBe(true);
    }, 15_000);
  });

  describe("when the app refuses the call before it reaches the machine", () => {
    /** @scenario "A validation refusal reaches Langy as the issues, not as a lost call" */
    it("returns the issues so the model fixes the parameters", async () => {
      const fetchMock = vi.fn(async (url: string) => {
        const path = new URL(url).pathname;
        if (path === "/api/langy/local/calls") {
          return {
            ok: false,
            status: 400,
            json: async () => ({
              error: {
                type: "bad_request",
                code: "langy_api_request_invalid",
                message: "Invalid request body.",
                meta: {
                  issues: [
                    {
                      path: ["params", "edits", 0, "oldText"],
                      message: "String must contain at least 1 character(s)",
                    },
                  ],
                },
              },
            }),
          };
        }
        throw new Error(`unexpected request to ${path}`);
      });
      vi.stubGlobal("fetch", fetchMock);

      const text = textOf(
        await registeredTools()
          .get("local_edit")!
          .execute("t_refused", { path: ".env", edits: [{ oldText: "", newText: "X=1" }] }),
      );

      expect(text).toContain("params.edits.0.oldText");
      expect(text).toContain("at least 1 character");
      expect(text).toContain("call the tool again");
      expect(text).not.toContain(CALL_LOST_PUSHBACK);
      expect(text).not.toContain("not connected any more");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the turn is stopped", () => {
    /** @scenario "Stopping the turn cancels the command on the machine" */
    it("cancels the call on the machine and reads cancelled", async () => {
      const { calls } = fakeApp({
        "/api/langy/local/calls": [{ callId: "call_6" }],
        "/api/langy/local/calls/call_6": [{ callId: "call_6", state: "running" }],
        "/api/langy/local/calls/call_6/cancel": [{}],
      });
      const controller = new AbortController();
      const running = registeredTools()
        .get("local_bash")!
        .execute("t6", { command: "pnpm test" }, controller.signal);
      await vi.waitFor(() => expect(calls.length).toBeGreaterThan(1));
      controller.abort();

      await expect(running).rejects.toThrow("cancelled");
      expect(calls.some((call) => call.url.endsWith("/api/langy/local/calls/call_6/cancel"))).toBe(
        true,
      );
    });
  });

  describe("when code access is asked for in the conversation's first seconds", () => {
    /** @scenario "A code access check that beats the conversation projection waits for it" */
    it("repeats the read until the projection answers, then raises the card", async () => {
      const app = appWithLaggingProjection(2);

      const text = await readCodeAccess({ retry: { windowMs: 2_000, beatMs: 5 } });

      expect(app.workspaceReads()).toBe(3);
      expect(text.startsWith("The code access card is shown to the user.")).toBe(true);
      expect(text).toContain("npx langwatch@latest langy --share-control");
    });

    /** @scenario "A code access check whose conversation never appears says the app did not answer" */
    it("gives the usual pushback once the window is over", async () => {
      const app = appWithLaggingProjection(Number.MAX_SAFE_INTEGER);

      const text = await readCodeAccess({ retry: { windowMs: 40, beatMs: 5 } });

      expect(app.workspaceReads()).toBeGreaterThan(1);
      expect(text).toBe(
        "LangWatch did not answer the code access check. Tell the user in one line and end your turn.",
      );
      expect(
        app.fetchMock.mock.calls.some(([url]) => String(url).includes("/api/langy/local/requests")),
      ).toBe(false);
    });
  });

  describe("when code access is asked for in the conversation's first seconds", () => {
    /** One app whose workspace read says "not found" a given number of times first. */
    function appWithLaggingProjection(notFoundReads: number) {
      let workspaceReads = 0;
      const fetchMock = vi.fn(async (url: string) => {
        const path = new URL(url).pathname;
        if (path === "/api/langy/local/workspace") {
          workspaceReads += 1;
          if (workspaceReads <= notFoundReads) {
            return {
              ok: false,
              status: 404,
              json: async () => ({ error: { code: "langy_conversation_not_found" } }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              connected: false,
              codeAccessPreference: null,
              github: { installed: false },
            }),
          };
        }
        if (path === "/api/langy/local/requests") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              request: { id: "req_1", expiresAt: "2026-09-03T10:00:00.000Z" },
              command: "npx langwatch@latest langy --share-control",
            }),
          };
        }
        throw new Error(`no fake answer for ${path}`);
      });
      vi.stubGlobal("fetch", fetchMock);
      return { fetchMock, workspaceReads: () => workspaceReads };
    }

    /** @scenario "A code access check that beats the conversation projection waits for it" */
    it("repeats the read until the projection answers, then raises the card", async () => {
      const app = appWithLaggingProjection(2);

      const text = await readCodeAccess({ retry: { windowMs: 2_000, beatMs: 5 } });

      expect(app.workspaceReads()).toBe(3);
      expect(text.startsWith("The code access card is shown to the user.")).toBe(true);
      expect(text).toContain("npx langwatch@latest langy --share-control");
    });

    /** @scenario "A code access check whose conversation never appears says the app did not answer" */
    it("gives the usual pushback once the window is over", async () => {
      const app = appWithLaggingProjection(Number.MAX_SAFE_INTEGER);

      const text = await readCodeAccess({ retry: { windowMs: 40, beatMs: 5 } });

      expect(app.workspaceReads()).toBeGreaterThan(1);
      expect(text).toBe(
        "LangWatch did not answer the code access check. Tell the user in one line and end your turn.",
      );
      expect(
        app.fetchMock.mock.calls.some(([url]) => String(url).includes("/api/langy/local/requests")),
      ).toBe(false);
    });
  });

  describe("when code access is asked for", () => {
    /** @scenario "A folder connected to this conversation answers with its facts, not a card" */
    it("gives the folder facts when the folder is connected, and records no request", async () => {
      const { calls } = fakeApp({
        "/api/langy/local/workspace": [
          {
            connected: true,
            codeAccessPreference: null,
            github: { installed: true, accountLogin: "acme" },
            workspace: {
              root: "/Users/dev/acme-app",
              name: "acme-app",
              gitBranch: "main",
              gitRemote: "git@github.com:acme/acme-app.git",
              gitDirty: false,
              os: "darwin",
              nodeVersion: "v22.14.0",
              pythonVersion: "3.12.1",
              ghAuthenticated: true,
              packageManager: "pnpm",
            },
          },
        ],
      });

      const text = textOf(await registeredTools().get(CODE_ACCESS_TOOL_NAME)!.execute("t7", {}));

      expect(text).toContain("/Users/dev/acme-app");
      expect(text).toContain("main");
      expect(text).toContain("pnpm");
      expect(text).toContain("local_* tools");
      expect(calls.map((call) => call.method)).toEqual(["GET"]);
      expect(text.startsWith("The code access card is shown to the user.")).toBe(false);
    });

    it("points at the github skill when the user remembered GitHub", async () => {
      fakeApp({
        "/api/langy/local/workspace": [
          {
            connected: false,
            codeAccessPreference: "github",
            github: { installed: true, accountLogin: "acme" },
          },
        ],
      });

      const text = textOf(await registeredTools().get(CODE_ACCESS_TOOL_NAME)!.execute("t8", {}));

      expect(text).toContain("remembered GitHub");
      expect(text).toContain("github skill");
    });

    it("records the request and tells the model to end its turn", async () => {
      const { calls } = fakeApp({
        "/api/langy/local/workspace": [
          {
            connected: false,
            codeAccessPreference: null,
            github: { installed: false },
          },
        ],
        "/api/langy/local/requests": [
          {
            request: { id: "req_1", expiresAt: "2026-09-03T10:00:00.000Z" },
            command: "npx langwatch@latest langy --share-control",
          },
        ],
      });

      const text = textOf(
        await registeredTools()
          .get(CODE_ACCESS_TOOL_NAME)!
          .execute("t9", { reason: "add tracing" }),
      );

      expect(calls[0]?.url).toBe(
        "http://app.test/api/langy/local/workspace?conversationId=langyconv_1",
      );
      expect(calls[1]?.method).toBe("POST");
      expect(calls[1]?.url).toBe("http://app.test/api/langy/local/requests");
      expect(calls[1]?.body).toEqual({ conversationId: "langyconv_1" });
      // The panel reads this first line to tell a call that RAISED the card
      // from one the tool answered itself, and draws a card only for the
      // first. `LANGY_CODE_ACCESS_CARD_ANSWER` in
      // modules/langy/browser (langyCodeAccessTool) is the
      // same words; change one and change the other.
      expect(text.startsWith("The code access card is shown to the user.")).toBe(true);
      expect(text).toContain("npx langwatch@latest langy --share-control");
      expect(text).toContain("END YOUR TURN");
      expect(text).toContain("Say in one line what you will change");
    });

    /** @scenario "With the describe offer the turn ends on the card without a word" */
    it("ends the turn without a word when the describe option is offered", async () => {
      fakeApp({
        "/api/langy/local/workspace": [
          {
            connected: false,
            codeAccessPreference: null,
            github: { installed: false },
          },
        ],
        "/api/langy/local/requests": [
          {
            request: { id: "req_2", expiresAt: "2026-09-03T10:00:00.000Z" },
            command: "npx langwatch@latest langy --share-control",
          },
        ],
      });

      const text = textOf(
        await registeredTools()
          .get(CODE_ACCESS_TOOL_NAME)!
          .execute("t10", { reason: "wire tracing in", offer_describe: true }),
      );

      expect(text.startsWith("The code access card is shown to the user.")).toBe(true);
      expect(text).toContain("END YOUR TURN now, without another word");
      expect(text).not.toContain("Say in one line");
      expect(text).toContain("would rather describe the agent");
    });
  });
});

describe("a local call's own wait", () => {
  it("outlasts the longest command a call may ask for plus an unanswered permission card", () => {
    expect(CALL_MAX_WAIT_MS).toBeGreaterThan(60 * 60 * 1000 + 10 * 60 * 1000);
  });
});
