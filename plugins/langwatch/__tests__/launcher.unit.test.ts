/**
 * The launcher against fake CLIs that record their argv, so the order and hand-over are observable;
 * it always exits zero. Each case builds its environment from scratch, free of `CLAUDECODE` and
 * `HOME`.
 * @see specs/ai-governance/agent-plugin/plugin-package.feature
 */

import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const launcher = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "launch.mjs");

interface LauncherRun {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

let scratch: string;
let home: string;
/** Where the fakes write what they were run with. */
let probe: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "langwatch-launcher-"));
  home = join(scratch, "home");
  mkdirSync(home, { recursive: true });
  probe = join(scratch, "probe.json");
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * A fake CLI entry script for the recorded-location branch. It records its
 * argv and whatever arrived on stdin, prints what it was told to, and exits
 * how it was told to.
 */
const fakeRecordedEntry = ({
  exitCode = 0,
  stdout = "",
}: { exitCode?: number; stdout?: string } = {}): string => {
  const entry = join(scratch, "recorded", "cli.js");
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(
    entry,
    [
      "const fs = require('node:fs');",
      "let stdin = '';",
      "try { stdin = fs.readFileSync(0, 'utf8'); } catch {}",
      `fs.writeFileSync(${JSON.stringify(probe)}, JSON.stringify({ via: 'recorded', argv: process.argv.slice(2), stdin }));`,
      stdout ? `process.stdout.write(${JSON.stringify(stdout)});` : "",
      `process.exit(${exitCode});`,
    ].join("\n"),
  );
  return entry;
};

/** A fake `langwatch` on PATH: a shell script that records its argv. */
const fakePathCli = (): string => {
  const bin = join(scratch, "bin");
  mkdirSync(bin, { recursive: true });
  const script = join(bin, "langwatch");
  writeFileSync(script, `#!/bin/sh\nprintf '{"via":"path","argv":"%s"}' "$*" > "${probe}"\n`);
  chmodSync(script, 0o755);
  return bin;
};

const writeCliConfig = (location: { node: string; entry: string }): void => {
  mkdirSync(join(home, ".langwatch"), { recursive: true });
  writeFileSync(
    join(home, ".langwatch", "config.json"),
    JSON.stringify({ cli_location: location }),
  );
};

const readProbe = (): { via: string; argv: string | string[]; stdin?: string } | null =>
  existsSync(probe)
    ? (JSON.parse(readFileSync(probe, "utf8")) as { via: string; argv: string[] })
    : null;

/**
 * Runs the launcher as hooks.json does, minus the shell, with a scratch environment. `PATH` holds
 * only what the case put there, since a global npm install puts `langwatch` beside node.
 */
const runLauncher = ({
  hook,
  path = [],
  env = { CLAUDECODE: "1" },
  payload = { session_id: "session-1", hook_event_name: "SessionStart" },
}: {
  hook: string;
  path?: string[];
  env?: Record<string, string>;
  payload?: unknown;
}): Promise<LauncherRun> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [launcher, hook], {
      cwd: scratch,
      env: {
        PATH: path.join(":"),
        HOME: home,
        ...env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
    child.stdin.end(JSON.stringify(payload));
  });

/** A CLI that takes far longer than Claude Code gives a SessionEnd hook, then records its stdin. */
const slowRecordedEntry = (delayMs: number): string => {
  const entry = join(scratch, "recorded", "slow-cli.js");
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(
    entry,
    [
      "const fs = require('node:fs');",
      "const stdin = fs.readFileSync(0, 'utf8');",
      `setTimeout(() => fs.writeFileSync(${JSON.stringify(probe)}, JSON.stringify({ via: 'recorded', argv: process.argv.slice(2), stdin })), ${delayMs});`,
    ].join("\n"),
  );
  return entry;
};

describe("the launcher at the end of a session", () => {
  describe("given a session that kept no transcript", () => {
    /** @scenario "The end of a session without a transcript is reported in the background" */
    it("exits before the CLI is done, and the CLI still gets the hook's stdin", async () => {
      writeCliConfig({ node: process.execPath, entry: slowRecordedEntry(1_500) });
      const payload = {
        session_id: "session-1",
        hook_event_name: "SessionEnd",
        transcript_path: join(scratch, "never-written.jsonl"),
      };

      const run = await runLauncher({ hook: "session-end", payload });

      expect(run).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(readProbe()).toBeNull();
      await expect.poll(readProbe, { timeout: 10_000 }).not.toBeNull();
      const ran = readProbe();
      expect(ran?.argv).toEqual(["ingest", "hook", "claude-code"]);
      expect(JSON.parse(ran?.stdin ?? "{}")).toEqual(payload);
    });
  });

  describe("given a session that kept its transcript, or a payload naming none", () => {
    /** @scenario "The end of a session without a transcript is reported in the background" */
    it("runs no CLI", async () => {
      writeCliConfig({ node: process.execPath, entry: fakeRecordedEntry() });
      const transcript = join(scratch, "session.jsonl");
      writeFileSync(transcript, "");

      for (const payload of [
        { session_id: "s", hook_event_name: "SessionEnd", transcript_path: transcript },
        { session_id: "s", hook_event_name: "SessionEnd" },
      ]) {
        const run = await runLauncher({ hook: "session-end", payload });
        expect(run.exitCode).toBe(0);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));

      expect(readProbe()).toBeNull();
    });
  });
});

describe("the launcher after a Bash call", () => {
  describe("given a call that declares the session's context", () => {
    it("runs the CLI with the hook's stdin and waits for it", async () => {
      writeCliConfig({ node: process.execPath, entry: fakeRecordedEntry() });
      const payload = {
        session_id: "session-1",
        hook_event_name: "PostToolUse",
        agent_id: "agent-a",
        tool_name: "Bash",
        tool_input: { command: "cd /repo/wt && langwatch ingest context" },
        tool_response: { stdout: "Declaring wt. [langwatch-ref 0123456789abcdef]" },
      };

      const run = await runLauncher({ hook: "tool-context", payload });

      expect(run.exitCode).toBe(0);
      const ran = readProbe();
      expect(ran?.argv).toEqual(["ingest", "hook", "claude-code"]);
      expect(JSON.parse(ran?.stdin ?? "{}")).toEqual(payload);
    });
  });

  describe("given any other Bash call", () => {
    it("runs no CLI", async () => {
      writeCliConfig({ node: process.execPath, entry: fakeRecordedEntry() });

      const run = await runLauncher({
        hook: "tool-context",
        payload: {
          session_id: "session-1",
          hook_event_name: "PostToolUse",
          tool_name: "Bash",
          tool_input: { command: "git status" },
        },
      });

      expect(run.exitCode).toBe(0);
      expect(readProbe()).toBeNull();
    });
  });
});

describe("the launcher's resolution order", () => {
  describe("given a recorded location that exists and a langwatch on PATH", () => {
    /** @scenario "The launcher runs the CLI at its recorded location before the one on PATH" */
    it("runs the recorded entry under the recorded node, with the hook command and the hook's stdin", async () => {
      const entry = fakeRecordedEntry();
      writeCliConfig({ node: process.execPath, entry });
      const bin = fakePathCli();

      const run = await runLauncher({ hook: "session-context", path: [bin] });

      expect(run.exitCode).toBe(0);
      expect(run.stdout).toBe("");
      const ran = readProbe();
      expect(ran?.via).toBe("recorded");
      expect(ran?.argv).toEqual(["ingest", "hook", "claude-code"]);
      expect(JSON.parse(ran?.stdin ?? "{}")).toMatchObject({ session_id: "session-1" });
    });
  });

  describe("given a recorded entry script that no longer exists", () => {
    /** @scenario "The launcher falls through to PATH when the recorded location is stale" */
    it("runs the langwatch on PATH instead", async () => {
      writeCliConfig({
        node: process.execPath,
        entry: join(scratch, "upgraded-away", "cli.js"),
      });
      const bin = fakePathCli();

      const run = await runLauncher({ hook: "session-context", path: [bin] });

      expect(run.exitCode).toBe(0);
      expect(readProbe()).toEqual({ via: "path", argv: "ingest hook claude-code" });
    });

    it("runs the langwatch on PATH when the recorded node binary is the stale one", async () => {
      const entry = fakeRecordedEntry();
      writeCliConfig({ node: join(scratch, "no-such-node"), entry });
      const bin = fakePathCli();

      await runLauncher({ hook: "session-context", path: [bin] });

      expect(readProbe()?.via).toBe("path");
    });
  });

  describe("given a PATH entry whose langwatch cannot be run", () => {
    /** @scenario "The launcher skips a PATH entry whose langwatch cannot be run" */
    it("skips a directory named langwatch and runs the real one further down PATH", async () => {
      const decoy = join(scratch, "decoy-dir");
      mkdirSync(join(decoy, "langwatch"), { recursive: true });
      const bin = fakePathCli();

      const run = await runLauncher({ hook: "session-context", path: [decoy, bin] });

      expect(run.exitCode).toBe(0);
      expect(readProbe()).toEqual({ via: "path", argv: "ingest hook claude-code" });
    });

    it("skips a langwatch with no execute bit and runs the real one further down PATH", async () => {
      const decoy = join(scratch, "decoy-file");
      mkdirSync(decoy, { recursive: true });
      const unrunnable = join(decoy, "langwatch");
      writeFileSync(unrunnable, "#!/bin/sh\nexit 1\n");
      chmodSync(unrunnable, 0o644);
      const bin = fakePathCli();

      const run = await runLauncher({ hook: "session-context", path: [decoy, bin] });

      expect(run.exitCode).toBe(0);
      expect(readProbe()).toEqual({ via: "path", argv: "ingest hook claude-code" });
    });
  });

  describe("given the guidance hook", () => {
    /** @scenario "The launcher maps the guidance hook to the guidance command" */
    it("runs the CLI's guidance command and forwards its stdout", async () => {
      const entry = fakeRecordedEntry({ stdout: '{"hookSpecificOutput":{}}\n' });
      writeCliConfig({ node: process.execPath, entry });

      const run = await runLauncher({ hook: "session-guidance" });

      expect(run.exitCode).toBe(0);
      expect(run.stdout).toBe('{"hookSpecificOutput":{}}\n');
      expect(readProbe()?.argv).toEqual(["ingest", "guidance", "claude-code"]);
    });
  });
});

describe("the launcher's exit-zero guarantee", () => {
  describe("given a CLI that exits non-zero", () => {
    /** @scenario "The launcher exits zero whatever the CLI did" */
    it("still exits zero", async () => {
      const entry = fakeRecordedEntry({ exitCode: 7 });
      writeCliConfig({ node: process.execPath, entry });

      const run = await runLauncher({ hook: "session-context" });

      expect(readProbe()?.via).toBe("recorded");
      expect(run.exitCode).toBe(0);
    });
  });

  describe("given a hook name this launcher does not know", () => {
    /** @scenario "The launcher runs nothing for a hook it does not know" */
    it("runs nothing and exits zero", async () => {
      const bin = fakePathCli();

      const run = await runLauncher({ hook: "session-from-the-future", path: [bin] });

      expect(run.exitCode).toBe(0);
      expect(run.stdout).toBe("");
      expect(readProbe()).toBeNull();
    });
  });

  describe("given an environment without the Claude Code markers", () => {
    /** @scenario "An agent that is not Claude Code is never reported as Claude Code" */
    it("runs nothing and exits zero", async () => {
      const bin = fakePathCli();

      const run = await runLauncher({ hook: "session-context", path: [bin], env: {} });

      expect(run.exitCode).toBe(0);
      expect(run.stdout).toBe("");
      expect(readProbe()).toBeNull();
    });
  });

  describe("given Grok running the plugin's hook, with the Claude markers it sets", () => {
    /** @scenario The Claude plugin's hook run by Grok posts nothing */
    it("runs nothing and exits zero", async () => {
      const bin = fakePathCli();

      const run = await runLauncher({
        hook: "session-context",
        path: [bin],
        env: { CLAUDE_PROJECT_DIR: "/repo", GROK_HOOK_EVENT: "session_start" },
      });

      expect(run.exitCode).toBe(0);
      expect(run.stdout).toBe("");
      expect(readProbe()).toBeNull();
    });
  });

  describe("given a config file that is not JSON", () => {
    it("falls through to PATH and exits zero", async () => {
      mkdirSync(join(home, ".langwatch"), { recursive: true });
      writeFileSync(join(home, ".langwatch", "config.json"), "{not json");
      const bin = fakePathCli();

      const run = await runLauncher({ hook: "session-context", path: [bin] });

      expect(run.exitCode).toBe(0);
      expect(readProbe()?.via).toBe("path");
    });
  });
});

describe("the launcher on a prompt", () => {
  const prompt = { session_id: "session-1", hook_event_name: "UserPromptSubmit", prompt: "hi" };

  describe("given no attribute providers installed", () => {
    /** @scenario "No providers, no cost" */
    it("runs no CLI", async () => {
      const bin = fakePathCli();

      const run = await runLauncher({ hook: "session-attributes", path: [bin], payload: prompt });

      expect(run.exitCode).toBe(0);
      expect(readProbe()).toBeNull();
    });
  });

  describe("given only files the CLI would not run in the providers folder", () => {
    it("runs no CLI", async () => {
      const providers = join(home, ".langwatch", "attribute-providers");
      mkdirSync(join(providers, "kanban.d"), { recursive: true });
      writeFileSync(join(providers, "README.md"), "notes\n", { mode: 0o644 });
      writeFileSync(join(providers, "laze"), "#!/bin/sh\n", { mode: 0o644 });
      writeFileSync(join(providers, "langwatch"), "#!/bin/sh\n", { mode: 0o755 });
      writeCliConfig({ node: process.execPath, entry: fakeRecordedEntry() });

      const run = await runLauncher({ hook: "session-attributes", payload: prompt });

      expect(run.exitCode).toBe(0);
      expect(readProbe()).toBeNull();
    });
  });

  describe("given a provider in the folder beside the CLI config", () => {
    it("runs the CLI's hook command with the prompt payload", async () => {
      const providers = join(home, ".langwatch", "attribute-providers");
      mkdirSync(providers, { recursive: true });
      writeFileSync(join(providers, "kanban"), "#!/bin/sh\n", { mode: 0o755 });
      writeCliConfig({ node: process.execPath, entry: fakeRecordedEntry() });

      const run = await runLauncher({ hook: "session-attributes", payload: prompt });

      expect(run.exitCode).toBe(0);
      const ran = readProbe();
      expect(ran?.argv).toEqual(["ingest", "hook", "claude-code"]);
      expect(JSON.parse(ran?.stdin ?? "{}")).toMatchObject({ prompt: "hi" });
    });
  });
});
