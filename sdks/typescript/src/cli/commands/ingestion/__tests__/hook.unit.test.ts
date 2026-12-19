/**
 * Hook payloads: repo, branch, worktree, agent, trace.
 * Feature: specs/ai-governance/cli-wrappers/session-context-hook.feature
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it } from "vitest";

import { LANGWATCH_SDK_VERSION } from "@/internal/constants";

import {
  attributesOf,
  ENDPOINT,
  installHookHarness,
  recordOf,
  SESSION_ID,
  TRACEPARENT,
} from "./hook-harness";

const hook = installHookHarness();
const { posted } = hook;

describe("the session context hook", () => {
  describe("given a session inside a git worktree with an origin remote", () => {
    /** @scenario "The hook posts repo, branch and worktree for the session" */
    it("posts one record carrying the session, repository, branch and worktree", async () => {
      await hook.runHook();

      expect(posted).toHaveLength(1);
      expect(posted[0]!.url).toBe(`${ENDPOINT}/v1/logs`);
      expect(recordOf(posted[0]!).eventName).toBe("langwatch.session_context");
      expect(attributesOf(posted[0]!)).toMatchObject({
        "session.id": SESSION_ID,
        "coding_agent.name": "claude_code",
        "vcs.repository.host": "github.com",
        "vcs.repository.owner": "langwatch",
        "vcs.repository.name": "langwatch",
        "vcs.ref.head.name": "feat/session-context",
        "vcs.worktree.name": "review",
      });
      expect(hook.exits).toEqual([]);
    });

    describe("when it sends the context record", () => {
      it("includes the configured credentials, CLI identity, and content type", async () => {
        await hook.runHook({
          env: {
            OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer ik-lw-abc_secret",
          },
        });

        expect(posted[0]!.headers).toEqual({
          Authorization: "Bearer ik-lw-abc_secret",
          "content-type": "application/json",
          "X-LangWatch-Surface": "cli",
          "user-agent": `langwatch-sdk-node/${LANGWATCH_SDK_VERSION}`,
          "x-langwatch-sdk-name": "langwatch-observability-sdk",
          "x-langwatch-sdk-language": "typescript",
          "x-langwatch-sdk-version": LANGWATCH_SDK_VERSION,
          "x-langwatch-sdk-platform": "node",
        });
      });
    });

    it("takes the session id from the environment when the payload omits it", async () => {
      await hook.runHook({
        input: { cwd: "/repo/worktrees/review" },
        env: { CLAUDE_CODE_SESSION_ID: "env-session" },
      });

      expect(attributesOf(posted[0]!)["session.id"]).toBe("env-session");
    });

    it("omits the branch on a detached head and the worktree in the main checkout", async () => {
      await hook.runHook({
        git: {
          "remote get-url origin": "https://github.com/langwatch/langwatch.git",
          "rev-parse --git-dir": "/repo/.git",
          "rev-parse --git-common-dir": "/repo/.git",
        },
      });

      const attributes = attributesOf(posted[0]!);
      expect(attributes).not.toHaveProperty("vcs.ref.head.name");
      expect(attributes).not.toHaveProperty("vcs.worktree.name");
    });

    /** @scenario "A native worktree switch changes the reported checkout" */
    it("reports the payload's cwd over the launch directory variable", async () => {
      const byDirectory: Record<string, Record<string, string>> = {
        "/launch/checkout": {
          "remote get-url origin": "git@github.com:langwatch/langwatch.git",
          "branch --show-current": "main",
          "rev-parse --git-dir": "/launch/checkout/.git",
          "rev-parse --git-common-dir": "/launch/checkout/.git",
        },
        "/repo/worktrees/pr-123": {
          "remote get-url origin": "git@github.com:langwatch/langwatch.git",
          "branch --show-current": "fix/the-pr-branch",
          "rev-parse --git-dir": "/repo/.git/worktrees/pr-123",
          "rev-parse --git-common-dir": "/repo/.git",
          "rev-parse --show-toplevel": "/repo/worktrees/pr-123",
        },
      };
      await hook.runHook({
        input: { session_id: SESSION_ID, cwd: "/repo/worktrees/pr-123" },
        env: { CLAUDE_PROJECT_DIR: "/launch/checkout" },
        runGit: ({ args, cwd }) => byDirectory[cwd]?.[args.join(" ")] ?? null,
      });

      expect(attributesOf(posted[0]!)).toMatchObject({
        "vcs.ref.head.name": "fix/the-pr-branch",
        "vcs.worktree.name": "pr-123",
      });
    });

    /** @scenario "A payload with no cwd falls back to the launch directory" */
    it("reads the launch directory variable when the payload has no cwd", async () => {
      await hook.runHook({
        input: { session_id: SESSION_ID },
        env: { CLAUDE_PROJECT_DIR: "/launch/checkout" },
        runGit: ({ args, cwd }) =>
          cwd === "/launch/checkout"
            ? ({
                "remote get-url origin": "git@github.com:langwatch/langwatch.git",
                "branch --show-current": "main",
                "rev-parse --git-dir": "/launch/checkout/.git",
                "rev-parse --git-common-dir": "/launch/checkout/.git",
              }[args.join(" ")] ?? null)
            : null,
      });

      expect(attributesOf(posted[0]!)).toMatchObject({
        "vcs.ref.head.name": "main",
      });
    });
  });

  describe("given a session claude holds a name for", () => {
    /** @scenario "The session's name rides the context record" */
    it("carries the name the SessionStart payload reports", async () => {
      await hook.runHook({
        input: {
          session_id: SESSION_ID,
          cwd: "/repo/worktrees/review",
          session_title: "pr-reviewer",
        },
      });

      expect(attributesOf(posted[0]!)).toMatchObject({
        "vcs.repository.name": "langwatch",
        "langwatch.session.name": "pr-reviewer",
      });
    });

    /** @scenario "A mid-session rename reaches the next hook through the registry" */
    it("reads the current name from claude's live registry when the payload has none", async () => {
      // Two registry entries claim the session — a resumed session leaves
      // the old process's file behind — so the newest one must win.
      fs.mkdirSync(hook.claudeRegistryDir, { recursive: true });
      fs.writeFileSync(
        path.join(hook.claudeRegistryDir, "83000.json"),
        JSON.stringify({ sessionId: SESSION_ID, name: "stale", updatedAt: 1 }),
      );
      fs.writeFileSync(
        path.join(hook.claudeRegistryDir, "83315.json"),
        JSON.stringify({
          sessionId: SESSION_ID,
          name: "lw-renamed",
          updatedAt: 2,
        }),
      );

      await hook.runHook();

      expect(attributesOf(posted[0]!)["langwatch.session.name"]).toBe("lw-renamed");
    });

    /** @scenario "A named session posts even outside a git repository" */
    it("posts the session id and the name with no repository attributes", async () => {
      await hook.runHook({
        git: {},
        input: {
          session_id: SESSION_ID,
          cwd: "/repo/worktrees/review",
          session_title: "pr-reviewer",
        },
      });

      expect(posted).toHaveLength(1);
      const attributes = attributesOf(posted[0]!);
      expect(attributes).toMatchObject({
        "session.id": SESSION_ID,
        "langwatch.session.name": "pr-reviewer",
      });
      expect(attributes).not.toHaveProperty("vcs.repository.host");
      expect(attributes).not.toHaveProperty("vcs.repository.owner");
      expect(attributes).not.toHaveProperty("vcs.repository.name");
      expect(hook.exits).toEqual([]);
    });

    /** @scenario "Only claude's seam reads claude's registry" */
    it("never names another agent's session from claude's registry", async () => {
      fs.mkdirSync(hook.claudeRegistryDir, { recursive: true });
      fs.writeFileSync(
        path.join(hook.claudeRegistryDir, "83315.json"),
        JSON.stringify({
          sessionId: SESSION_ID,
          name: "claude-name",
          updatedAt: 1,
        }),
      );

      await hook.runHook({ tool: "codex" });

      expect(attributesOf(posted[0]!)).not.toHaveProperty("langwatch.session.name");
    });
  });

  describe("given claude's made-up placeholder name", () => {
    /** @scenario "Claude's placeholder name never names a session" */
    it("posts no name when the registry only holds the derived placeholder", async () => {
      fs.mkdirSync(hook.claudeRegistryDir, { recursive: true });
      fs.writeFileSync(
        path.join(hook.claudeRegistryDir, "83315.json"),
        JSON.stringify({
          pid: 83315,
          sessionId: SESSION_ID,
          name: "review-81",
          nameSource: "derived",
          updatedAt: 1,
        }),
      );

      await hook.runHook();

      expect(posted).toHaveLength(1);
      expect(attributesOf(posted[0]!)).not.toHaveProperty("langwatch.session.name");
    });

    /** @scenario "A placeholder an older hook posted is dropped" */
    it("sends the placeholder and the first typed prompt as the title to put back", async () => {
      fs.mkdirSync(hook.claudeRegistryDir, { recursive: true });
      fs.writeFileSync(
        path.join(hook.claudeRegistryDir, "83315.json"),
        JSON.stringify({
          pid: 83315,
          sessionId: SESSION_ID,
          name: "review-81",
          nameSource: "derived",
          updatedAt: 1,
        }),
      );
      const transcript = path.join(hook.stateDir, "transcript.jsonl");
      fs.writeFileSync(
        transcript,
        [
          JSON.stringify({ type: "permission-mode", permissionMode: "default" }),
          JSON.stringify({
            type: "user",
            isMeta: true,
            message: { role: "user", content: "<local-command-caveat>x</local-command-caveat>" },
          }),
          JSON.stringify({
            type: "user",
            message: { role: "user", content: "Fix the flaky login test\nIt fails on CI" },
          }),
        ].join("\n"),
      );

      await hook.runHook({
        env: { OTEL_LOG_USER_PROMPTS: "1" },
        input: {
          session_id: SESSION_ID,
          cwd: "/repo/worktrees/review",
          transcript_path: transcript,
        },
      });

      expect(attributesOf(posted[0]!)).toMatchObject({
        "langwatch.session.placeholder_name": "review-81",
        "langwatch.session.title": "Fix the flaky login test",
      });
    });

    /** @scenario "A placeholder an older hook posted is dropped" */
    it("sends no prompt text when the session does not log prompts", async () => {
      fs.mkdirSync(hook.claudeRegistryDir, { recursive: true });
      fs.writeFileSync(
        path.join(hook.claudeRegistryDir, "83315.json"),
        JSON.stringify({
          pid: 83315,
          sessionId: SESSION_ID,
          name: "review-81",
          nameSource: "derived",
          updatedAt: 1,
        }),
      );
      const transcript = path.join(hook.stateDir, "transcript.jsonl");
      fs.writeFileSync(
        transcript,
        JSON.stringify({ type: "user", message: { role: "user", content: "Fix the flaky test" } }),
      );

      await hook.runHook({
        input: {
          session_id: SESSION_ID,
          cwd: "/repo/worktrees/review",
          transcript_path: transcript,
        },
      });

      const attributes = attributesOf(posted[0]!);
      expect(attributes["langwatch.session.placeholder_name"]).toBe("review-81");
      expect(attributes).not.toHaveProperty("langwatch.session.title");
    });

    /** @scenario "A placeholder an older hook posted is dropped" */
    it("sends the placeholder even outside a git repository", async () => {
      fs.mkdirSync(hook.claudeRegistryDir, { recursive: true });
      fs.writeFileSync(
        path.join(hook.claudeRegistryDir, "83315.json"),
        JSON.stringify({
          pid: 83315,
          sessionId: SESSION_ID,
          name: "root-09",
          nameSource: "derived",
          updatedAt: 1,
        }),
      );

      await hook.runHook({ git: {} });

      expect(posted).toHaveLength(1);
      expect(attributesOf(posted[0]!)["langwatch.session.placeholder_name"]).toBe("root-09");
    });

    /** @scenario "Claude's placeholder name never names a session" */
    it("still posts a name the person gave the session", async () => {
      fs.mkdirSync(hook.claudeRegistryDir, { recursive: true });
      fs.writeFileSync(
        path.join(hook.claudeRegistryDir, "83315.json"),
        JSON.stringify({
          pid: 83315,
          sessionId: SESSION_ID,
          name: "pr-reviewer",
          nameSource: "user",
          updatedAt: 1,
        }),
      );

      await hook.runHook();

      expect(attributesOf(posted[0]!)["langwatch.session.name"]).toBe("pr-reviewer");
    });
  });

  describe("given a session rush started", () => {
    const PARENT = "7e4be06f-063c-4e16-bf28-112cc2734b3e";
    const plantRush = (sessions: Record<string, Record<string, unknown>>): string => {
      const home = path.join(hook.stateDir, "rush");
      for (const [rushId, config] of Object.entries(sessions)) {
        fs.mkdirSync(path.join(home, "sessions", rushId), { recursive: true });
        fs.writeFileSync(
          path.join(home, "sessions", rushId, "config.json"),
          JSON.stringify(config),
        );
      }
      return home;
    };

    /** @scenario "A session started in rush is named as rush names it" */
    it("names the session with its rush name", async () => {
      const home = plantRush({
        "0199a1f4": { id: "0199a1f4", sessionId: SESSION_ID, name: "Laze find bar focus" },
      });

      await hook.runHook({ env: { RUSH_SESSION: "0199a1f4", RUSH_HOME: home } });

      expect(attributesOf(posted[0]!)["langwatch.session.name"]).toBe("Laze find bar focus");
    });

    /** @scenario "A session started in rush is named as rush names it" */
    it("keeps a name the person gave in claude over the rush name", async () => {
      const home = plantRush({
        "0199a1f4": { id: "0199a1f4", sessionId: SESSION_ID, name: "rush name" },
      });
      fs.mkdirSync(hook.claudeRegistryDir, { recursive: true });
      fs.writeFileSync(
        path.join(hook.claudeRegistryDir, "83315.json"),
        JSON.stringify({
          pid: 83315,
          sessionId: SESSION_ID,
          name: "pr-reviewer",
          nameSource: "user",
          updatedAt: 1,
        }),
      );

      await hook.runHook({ env: { RUSH_SESSION: "0199a1f4", RUSH_HOME: home } });

      expect(attributesOf(posted[0]!)["langwatch.session.name"]).toBe("pr-reviewer");
    });

    /** @scenario "A session started in rush is named as rush names it" */
    it("names the session by rush over the title claude generated on its own", async () => {
      const home = plantRush({
        "0199a1f4": { id: "0199a1f4", sessionId: SESSION_ID, name: "Kanban Chat Claude" },
      });
      fs.mkdirSync(hook.claudeRegistryDir, { recursive: true });
      fs.writeFileSync(
        path.join(hook.claudeRegistryDir, "83315.json"),
        JSON.stringify({
          pid: 83315,
          sessionId: SESSION_ID,
          name: "Kanban Code",
          nameSource: "auto",
          updatedAt: 1,
        }),
      );

      await hook.runHook({ env: { RUSH_SESSION: "0199a1f4", RUSH_HOME: home } });

      expect(attributesOf(posted[0]!)["langwatch.session.name"]).toBe("Kanban Chat Claude");
    });

    it("keeps the title claude generated when the session is not in rush", async () => {
      fs.mkdirSync(hook.claudeRegistryDir, { recursive: true });
      fs.writeFileSync(
        path.join(hook.claudeRegistryDir, "83315.json"),
        JSON.stringify({
          pid: 83315,
          sessionId: SESSION_ID,
          name: "Kanban Code",
          nameSource: "auto",
          updatedAt: 1,
        }),
      );

      await hook.runHook();

      expect(attributesOf(posted[0]!)["langwatch.session.name"]).toBe("Kanban Code");
    });

    /** @scenario "A session started in rush is named as rush names it" */
    it("gives a claude started inside a rush session nothing of it", async () => {
      const home = plantRush({
        "7e4be06f": { id: "7e4be06f", sessionId: PARENT, name: "the parent's name" },
      });

      await hook.runHook({ env: { RUSH_SESSION: "7e4be06f", RUSH_HOME: home } });

      const attributes = attributesOf(posted[0]!);
      expect(attributes).not.toHaveProperty("langwatch.session.name");
      expect(attributes).not.toHaveProperty("parent_session_id");
    });

    /** @scenario "A rush session another session started is linked to it" */
    it("links a spawned session to the session that started it", async () => {
      const home = plantRush({
        "7e4be06f": { id: "7e4be06f", sessionId: PARENT, name: "Kanban Chat Claude" },
        "0199a1f4": {
          id: "0199a1f4",
          sessionId: SESSION_ID,
          name: "Review the diff",
          meta: { spawnedBy: "7e4be06f" },
        },
      });

      await hook.runHook({ env: { RUSH_SESSION: "0199a1f4", RUSH_HOME: home } });

      expect(attributesOf(posted[0]!)).toMatchObject({
        "langwatch.session.name": "Review the diff",
        parent_session_id: PARENT,
      });
    });
  });

  describe("given a claude run a tool started for its own job", () => {
    const plantRegistry = () => {
      fs.mkdirSync(hook.claudeRegistryDir, { recursive: true });
      fs.writeFileSync(
        path.join(hook.claudeRegistryDir, "83315.json"),
        JSON.stringify({
          pid: 83315,
          sessionId: SESSION_ID,
          name: "review-1f",
          nameSource: "derived",
          updatedAt: 1,
        }),
      );
    };

    /** @scenario "A claude run that keeps no transcript is marked auxiliary" */
    it("marks a run started with --no-session-persistence auxiliary", async () => {
      plantRegistry();

      await hook.runHook({
        processArgs: {
          83315: ["claude", "-p", "--model", "haiku", "--no-session-persistence", "--tools", ""],
        },
      });

      expect(attributesOf(posted[0]!)["langwatch.session.auxiliary"]).toBe("true");
    });

    /** @scenario "A claude run that keeps no transcript is marked auxiliary" */
    it("posts the mark even outside a git repository", async () => {
      plantRegistry();

      await hook.runHook({
        git: {},
        processArgs: { 83315: ["claude", "-p", "--no-session-persistence"] },
      });

      expect(posted).toHaveLength(1);
      expect(attributesOf(posted[0]!)).toMatchObject({
        "session.id": SESSION_ID,
        "langwatch.session.auxiliary": "true",
      });
    });

    /** @scenario "A claude run that keeps no transcript is marked auxiliary" */
    it("marks a run whose transcript is still missing when its turn ends", async () => {
      await hook.runHook({
        input: {
          session_id: SESSION_ID,
          cwd: "/repo/worktrees/review",
          hook_event_name: "Stop",
          transcript_path: path.join(hook.stateDir, "never-written.jsonl"),
        },
      });

      expect(attributesOf(posted[0]!)["langwatch.session.auxiliary"]).toBe("true");
    });

    /** @scenario "A claude run whose model call failed is still marked auxiliary" */
    it("marks a run that ended without a transcript and without a Stop", async () => {
      const transcript_path = path.join(hook.stateDir, "never-written.jsonl");
      const input = { session_id: SESSION_ID, cwd: "/repo/worktrees/review", transcript_path };

      await hook.runHook({ input: { ...input, hook_event_name: "SessionStart" } });
      await hook.runHook({ input: { ...input, hook_event_name: "SessionEnd" } });

      expect(posted).toHaveLength(2);
      expect(attributesOf(posted[0]!)).not.toHaveProperty("langwatch.session.auxiliary");
      expect(attributesOf(posted[1]!)["langwatch.session.auxiliary"]).toBe("true");
    });

    /** @scenario "A claude run whose model call failed is still marked auxiliary" */
    it("posts nothing at the end of a session that kept its transcript", async () => {
      const transcript = path.join(hook.stateDir, "session.jsonl");
      fs.writeFileSync(transcript, "");

      await hook.runHook({
        input: {
          session_id: SESSION_ID,
          cwd: "/repo/worktrees/review",
          hook_event_name: "SessionEnd",
          transcript_path: transcript,
        },
      });

      expect(posted).toHaveLength(0);
    });

    /** @scenario "A plain claude session carries no lineage" */
    it("marks nothing when the transcript exists, or before the first turn ends", async () => {
      const transcript = path.join(hook.stateDir, "session.jsonl");
      fs.writeFileSync(transcript, "");

      await hook.runHook({
        input: {
          session_id: SESSION_ID,
          cwd: "/repo/worktrees/review",
          hook_event_name: "Stop",
          transcript_path: transcript,
        },
      });
      await hook.runHook({
        input: {
          session_id: SESSION_ID,
          cwd: "/repo/worktrees/review",
          hook_event_name: "SessionStart",
          transcript_path: path.join(hook.stateDir, "not-yet.jsonl"),
        },
      });

      for (const request of posted) {
        expect(attributesOf(request)).not.toHaveProperty("langwatch.session.auxiliary");
      }
    });

    /** @scenario "A forked claude run is linked to the session it continues" */
    it("links a fork to the session it resumed", async () => {
      plantRegistry();

      await hook.runHook({
        processArgs: {
          83315: [
            "claude",
            "-p",
            "--resume",
            "7e4be06f-063c-4e16-bf28-112cc2734b3e",
            "--fork-session",
            "--no-session-persistence",
          ],
        },
      });

      expect(attributesOf(posted[0]!)).toMatchObject({
        parent_session_id: "7e4be06f-063c-4e16-bf28-112cc2734b3e",
        "langwatch.session.auxiliary": "true",
      });
    });

    /** @scenario "A plain claude session carries no lineage" */
    it("marks nothing when the command line cannot be read", async () => {
      plantRegistry();

      await hook.runHook();

      const attributes = attributesOf(posted[0]!);
      expect(attributes).not.toHaveProperty("langwatch.session.auxiliary");
      expect(attributes).not.toHaveProperty("parent_session_id");
    });

    /** @scenario "A plain claude session carries no lineage" */
    it("marks nothing for a resumed session that keeps its transcript", async () => {
      plantRegistry();

      await hook.runHook({
        processArgs: { 83315: ["claude", "--resume", "7e4be06f-063c-4e16-bf28-112cc2734b3e"] },
      });

      const attributes = attributesOf(posted[0]!);
      expect(attributes).not.toHaveProperty("langwatch.session.auxiliary");
      expect(attributes).not.toHaveProperty("parent_session_id");
    });

    /** @scenario "Only claude's seam reads claude's registry" */
    it("never reads a command line for another agent", async () => {
      plantRegistry();

      await hook.runHook({
        tool: "codex",
        processArgs: { 83315: ["claude", "-p", "--no-session-persistence"] },
      });

      expect(attributesOf(posted[0]!)).not.toHaveProperty("langwatch.session.auxiliary");
    });
  });

  describe("given a seam other than Claude Code's", () => {
    /** @scenario "The record declares the agent whose seam invoked it" */
    it.each([
      ["codex", "codex"],
      ["opencode", "opencode"],
    ])("declares %s when invoked for it", async (tool, agent) => {
      await hook.runHook({ tool });

      expect(posted).toHaveLength(1);
      expect(attributesOf(posted[0]!)).toMatchObject({
        "session.id": SESSION_ID,
        "coding_agent.name": agent,
        "vcs.repository.name": "langwatch",
        "vcs.ref.head.name": "feat/session-context",
      });
    });

    it("ignores Claude Code's variables when nested inside a Claude Code session", async () => {
      // A codex session started from a claude session inherits both, and
      // reading either would report the wrong session on the wrong checkout.
      await hook.runHook({
        tool: "codex",
        input: { session_id: SESSION_ID, cwd: "/repo/worktrees/review" },
        env: {
          CLAUDE_PROJECT_DIR: "/somewhere/else",
          CLAUDE_CODE_SESSION_ID: "the-parent-claude-session",
        },
        git: {
          "remote get-url origin": "git@github.com:langwatch/langwatch.git",
          "rev-parse --git-dir": "/repo/.git",
          "rev-parse --git-common-dir": "/repo/.git",
        },
      });

      expect(posted).toHaveLength(1);
      expect(attributesOf(posted[0]!)["session.id"]).toBe(SESSION_ID);
    });

    it("takes no session id from Claude Code's variable when the payload omits it", async () => {
      await hook.runHook({
        tool: "codex",
        input: { cwd: "/repo/worktrees/review" },
        env: { CLAUDE_CODE_SESSION_ID: "the-parent-claude-session" },
      });

      expect(posted).toEqual([]);
    });
  });

  describe("given a Stop invocation carrying the session's live trace", () => {
    /** @scenario "The Stop hook attaches the live trace context when present" */
    it("attaches that trace and span id to the record", async () => {
      await hook.runHook({
        input: {
          session_id: SESSION_ID,
          cwd: "/repo/worktrees/review",
          hook_event_name: "Stop",
        },
        env: { TRACEPARENT },
      });

      expect(recordOf(posted[0]!).traceId).toBe("16872e6253edb3e8748023ff172703c4");
      expect(recordOf(posted[0]!).spanId).toBe("be7ce7c6bf1173f5");
    });

    it("posts an unlinked record when no traceparent is in the environment", async () => {
      await hook.runHook({
        input: {
          session_id: SESSION_ID,
          cwd: "/repo/worktrees/review",
          hook_event_name: "SessionStart",
        },
      });

      expect(recordOf(posted[0]!)).not.toHaveProperty("traceId");
    });

    /** @scenario "A traceparent that names no live context leaves the record unlinked" */
    it("posts an unlinked record when the traceparent names no live context", async () => {
      // The all-zero ids OTel SDKs emit for an invalid context. Carrying them
      // would point the record at a trace that was never created.
      await hook.runHook({
        input: {
          session_id: SESSION_ID,
          cwd: "/repo/worktrees/review",
          hook_event_name: "Stop",
        },
        env: {
          TRACEPARENT: "00-00000000000000000000000000000000-0000000000000000-01",
        },
      });

      expect(recordOf(posted[0]!)).not.toHaveProperty("traceId");
      expect(recordOf(posted[0]!)).not.toHaveProperty("spanId");
    });
  });
});
