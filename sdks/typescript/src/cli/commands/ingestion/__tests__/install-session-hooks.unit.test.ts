/**
 * Wire session hooks for each tool; only mint is faked, config is real.
 * Feature: specs/ai-governance/cli-wrappers/session-context-hook.feature
 */

import type * as ChildProcessModule from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as CliApiModule from "@/cli/utils/governance/cli-api";
import {
  OPENCODE_HOOK_COMMAND,
  OPENCODE_PLUGIN_FILE_NAME,
} from "@/cli/utils/governance/opencode-plugin";
import { OWNED_HOOK_FILE_NAME } from "@/cli/utils/governance/session-context-agents";
import { sessionContextHookCommand } from "@/cli/utils/governance/session-context-hooks";
import { scanTelemetryTargets } from "@/cli/utils/governance/telemetry-targets";

// Hoisted, because the factory below is: a plain top-level const is still in
// its temporal dead zone if anything on the static import graph reaches
// cli-api before this line runs.
const { mintIngestionKeyMock } = vi.hoisted(() => ({
  mintIngestionKeyMock: vi.fn(),
}));

vi.mock("@/cli/utils/governance/cli-api", async () => {
  const actual = await vi.importActual<typeof CliApiModule>("@/cli/utils/governance/cli-api");
  return { ...actual, mintIngestionKey: mintIngestionKeyMock };
});

// No test may reach a real `claude`. A non-zero `plugin --help` is exactly what
// a release without the subcommand answers, so the install falls back to the
// hook entries these scenarios are about.
const { spawnSyncMock } = vi.hoisted(() => ({
  spawnSyncMock: vi.fn(() => ({ status: 1, stdout: "", stderr: "unknown" })),
}));
vi.mock("node:child_process", async () => {
  const actual = await vi.importActual<typeof ChildProcessModule>("node:child_process");
  return { ...actual, spawnSync: spawnSyncMock };
});

const entryFor = (tool: "claude_code" | "codex") => ({
  hooks: [{ type: "command", command: sessionContextHookCommand(tool), timeout: 10 }],
});

// Claude's SessionStart entry carries the guidance hook as a second command:
// same entry, so the one-langwatch-entry-per-event invariant holds.
const ourSessionStartEntry = {
  hooks: [
    {
      type: "command",
      command: sessionContextHookCommand("claude_code"),
      timeout: 10,
    },
    { type: "command", command: "langwatch ingest guidance claude-code", timeout: 10 },
  ],
};

const ourEntry = entryFor("claude_code");

const userEntry = {
  hooks: [{ type: "command", command: "./scripts/session-log.sh" }],
};

let tmpDir: string;
let settingsPath: string;
let codexHooksPath: string;
let codexConfigPath: string;
let opencodePluginDir: string;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
const origConfig = process.env.LANGWATCH_CLI_CONFIG;
const origHome = process.env.HOME;
const origUserprofile = process.env.USERPROFILE;
const origCopilotHome = process.env.COPILOT_HOME;
const origGrokHome = process.env.GROK_HOME;
let copilotHooksDir: string;
let grokHooksDir: string;

const readJson = (file = settingsPath): Record<string, any> =>
  JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, any>;

const runInstall = async (): Promise<void> => {
  const { installCommand } = await import("../install.js");
  await installCommand("claude_code", { hooksPath: settingsPath });
};

const runCodexInstall = async (): Promise<void> => {
  const { installCommand } = await import("../install.js");
  await installCommand("codex", { hooksPath: codexHooksPath, codexConfigPath });
};

const runOpencodeInstall = async (): Promise<void> => {
  const { installCommand } = await import("../install.js");
  await installCommand("opencode", { opencodePluginDir });
};

const runCopilotInstall = async (): Promise<void> => {
  const { installCommand } = await import("../install.js");
  await installCommand("copilot_cli");
};

const runGrokInstall = async (): Promise<void> => {
  const { installCommand } = await import("../install.js");
  await installCommand("grok_cli");
};

/** What `langwatch logout` does with the targets it finds, without its prompt or revoke. */
const removeTelemetryTargets = (): void => {
  for (const target of scanTelemetryTargets({ cwd: tmpDir }).filter((t) => t.present)) {
    target.remove();
  }
};

const stdout = (): string =>
  stdoutSpy.mock.calls.map((call: unknown[]) => String(call[0])).join("");

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-install-hooks-"));
  // The claude plugin state lives under the home directory, so point HOME at
  // the temp directory too: what the developer running these tests happens to
  // have installed must never decide which seam the install picks.
  process.env.HOME = tmpDir;
  process.env.USERPROFILE = tmpDir;
  settingsPath = path.join(tmpDir, ".claude", "settings.json");
  codexHooksPath = path.join(tmpDir, ".codex", "hooks.json");
  codexConfigPath = path.join(tmpDir, ".codex", "config.toml");
  opencodePluginDir = path.join(tmpDir, ".config", "opencode", "plugins");
  // Copilot's hook folder follows COPILOT_HOME first; unset, it is the one
  // under the temp HOME, and a developer's own relocated folder is never reached.
  delete process.env.COPILOT_HOME;
  copilotHooksDir = path.join(tmpDir, ".copilot", "hooks");
  delete process.env.GROK_HOME;
  grokHooksDir = path.join(tmpDir, ".grok", "hooks");

  const configPath = path.join(tmpDir, "config.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      access_token: "tok",
      control_plane_url: "http://app.example.com",
      gateway_url: "http://gateway.example.com",
      organization: { id: "o1", slug: "acme" },
    }),
  );
  process.env.LANGWATCH_CLI_CONFIG = configPath;

  mintIngestionKeyMock.mockResolvedValue({
    token: "ik-lw-abc0000000000000_secret",
    prefix: "ik-lw-abc0000000000000",
    endpoint: "http://app.example.com/api/otel",
  });
  stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});

afterEach(() => {
  stdoutSpy.mockRestore();
  if (origConfig === undefined) delete process.env.LANGWATCH_CLI_CONFIG;
  else process.env.LANGWATCH_CLI_CONFIG = origConfig;
  if (origHome === undefined) delete process.env.HOME;
  else process.env.HOME = origHome;
  if (origUserprofile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = origUserprofile;
  if (origCopilotHome === undefined) delete process.env.COPILOT_HOME;
  else process.env.COPILOT_HOME = origCopilotHome;
  if (origGrokHome === undefined) delete process.env.GROK_HOME;
  else process.env.GROK_HOME = origGrokHome;
  fs.rmSync(tmpDir, { recursive: true, force: true });
  vi.clearAllMocks();
});

describe("the claude_code ingestion install", () => {
  describe("given a settings file without the langwatch hooks", () => {
    /** @scenario "Installing claude_code merges the SessionStart, Stop and SessionEnd hooks idempotently" */
    it("leaves exactly one langwatch entry per hook event after two runs", async () => {
      await runInstall();
      await runInstall();

      expect(readJson().hooks).toEqual({
        SessionStart: [ourSessionStartEntry],
        Stop: [ourEntry],
        SessionEnd: [ourEntry],
      });
    });

    it("reports what it did to the settings file", async () => {
      await runInstall();
      expect(stdout()).toContain(`${settingsPath} session hooks created`);

      stdoutSpy.mockClear();
      await runInstall();
      expect(stdout()).toContain(`${settingsPath} session hooks already up to date`);
    });

    it("carries the action in the json report", async () => {
      const { installCommand } = await import("../install.js");
      await installCommand("claude_code", {
        hooksPath: settingsPath,
        json: true,
      });

      const report = JSON.parse(stdout()) as {
        session_hooks_action: string;
        session_hooks_path: string;
      };
      expect(report.session_hooks_action).toBe("created");
      expect(report.session_hooks_path).toBe(settingsPath);
    });

    it("writes no hooks when only the exports were asked for", async () => {
      const { installCommand } = await import("../install.js");
      await installCommand("claude_code", {
        hooksPath: settingsPath,
        envOnly: true,
      });

      expect(fs.existsSync(settingsPath)).toBe(false);
    });
  });

  describe("given a settings file with the user's own SessionStart hook", () => {
    beforeEach(() => {
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      fs.writeFileSync(
        settingsPath,
        JSON.stringify({ model: "claude-sonnet-5", hooks: { SessionStart: [userEntry] } }, null, 2),
      );
    });

    /** @scenario "User-authored hooks survive the merge untouched" */
    /** @scenario "The raw claude hooks carry the guidance entry" */
    it("keeps the user's entry exactly as it was, with ours alongside", async () => {
      await runInstall();

      const settings = readJson();
      expect(settings.hooks.SessionStart).toEqual([userEntry, ourSessionStartEntry]);
      expect(settings.model).toBe("claude-sonnet-5");
    });
  });
});

describe("the codex ingestion install", () => {
  describe("given a codex hooks file without the langwatch hooks", () => {
    /** @scenario "Installing codex merges the same hooks into the codex hooks file" */
    it("leaves exactly one langwatch entry per hook event, running the codex command", async () => {
      await runCodexInstall();
      await runCodexInstall();

      expect(readJson(codexHooksPath).hooks).toEqual({
        SessionStart: [entryFor("codex")],
        Stop: [entryFor("codex")],
      });
      expect(sessionContextHookCommand("codex")).toBe("langwatch ingest hook codex");
    });

    /** @scenario "The codex install tells the user Codex asks for review once" */
    it("says Codex asks the user to review the hook before it runs", async () => {
      await runCodexInstall();

      expect(stdout()).toContain(`${codexHooksPath} session hooks created`);
      expect(stdout()).toContain(
        "Codex asks you to review a newly added hook the next time you start it",
      );
    });

    it("still writes the otel activation block it always wrote", async () => {
      await runCodexInstall();

      expect(fs.readFileSync(codexConfigPath, "utf8")).toContain("[otel]");
    });

    it("writes no hooks when only the exports were asked for", async () => {
      const { installCommand } = await import("../install.js");
      await installCommand("codex", {
        hooksPath: codexHooksPath,
        codexConfigPath,
        envOnly: true,
      });

      expect(fs.existsSync(codexHooksPath)).toBe(false);
    });
  });
});

describe("the opencode ingestion install", () => {
  describe("given a plugin directory without the langwatch plugin", () => {
    /** @scenario "Installing opencode writes the session context plugin" */
    it("leaves exactly one plugin file after two runs, running the opencode command", async () => {
      await runOpencodeInstall();
      await runOpencodeInstall();

      expect(fs.readdirSync(opencodePluginDir)).toEqual([OPENCODE_PLUGIN_FILE_NAME]);
      expect(
        fs.readFileSync(path.join(opencodePluginDir, OPENCODE_PLUGIN_FILE_NAME), "utf8"),
      ).toContain(JSON.stringify(OPENCODE_HOOK_COMMAND.split(" ")));
    });

    it("reports what it did and says the user's own plugins are untouched", async () => {
      await runOpencodeInstall();

      expect(stdout()).toContain("session plugin created");
      expect(stdout()).toContain("Your own plugins are");
    });

    it("writes no plugin when only the exports were asked for", async () => {
      const { installCommand } = await import("../install.js");
      await installCommand("opencode", { opencodePluginDir, envOnly: true });

      expect(fs.existsSync(opencodePluginDir)).toBe(false);
    });
  });
});

describe("the copilot ingestion install", () => {
  /** LangWatch's file, in the format the Copilot CLI and VS Code both load. */
  const copilotHookEntry = {
    type: "command",
    bash: "langwatch ingest hook copilot",
    powershell: "langwatch ingest hook copilot",
    timeoutSec: 10,
  };

  describe("given a Copilot hooks folder without the LangWatch file", () => {
    /** @scenario "Installing copilot writes LangWatch's own hook file" */
    it("leaves exactly one LangWatch file after two runs, running the copilot hook", async () => {
      await runCopilotInstall();
      await runCopilotInstall();

      expect(fs.readdirSync(copilotHooksDir)).toEqual([OWNED_HOOK_FILE_NAME]);
      expect(readJson(path.join(copilotHooksDir, OWNED_HOOK_FILE_NAME))).toEqual({
        version: 1,
        hooks: {
          sessionStart: [copilotHookEntry],
          agentStop: [copilotHookEntry],
        },
      });
    });

    it("reports the file and says the user's own hook files are untouched", async () => {
      await runCopilotInstall();

      expect(stdout()).toContain(`~/.copilot/hooks/${OWNED_HOOK_FILE_NAME} session hooks created`);
      expect(stdout()).toContain("own hook files are untouched");
    });

    it("mints the key under the CLI's own source type", async () => {
      const { installCommand } = await import("../install.js");
      await installCommand("copilot_cli", { json: true });

      expect(mintIngestionKeyMock.mock.calls[0]?.[1]).toBe("copilot_cli");
      expect(JSON.parse(stdout())).toMatchObject({
        tool: "copilot_cli",
        source_type: "copilot_cli",
        session_hooks_action: "created",
      });
    });

    it("writes no hook file when only the exports were asked for", async () => {
      const { installCommand } = await import("../install.js");
      await installCommand("copilot_cli", { envOnly: true });

      expect(fs.existsSync(copilotHooksDir)).toBe(false);
    });
  });

  describe("given COPILOT_HOME points at another folder", () => {
    /** @scenario "The Copilot hook file follows COPILOT_HOME" */
    it("writes the LangWatch file under that folder's hooks directory", async () => {
      const relocated = path.join(tmpDir, "elsewhere", "copilot");
      process.env.COPILOT_HOME = relocated;

      await runCopilotInstall();

      expect(fs.readdirSync(path.join(relocated, "hooks"))).toEqual([OWNED_HOOK_FILE_NAME]);
      expect(fs.existsSync(copilotHooksDir)).toBe(false);
    });
  });

  describe("given a Copilot hooks folder holding a hook file the user wrote", () => {
    const userHookFile = () => path.join(copilotHooksDir, "my-hooks.json");
    const userHookBytes = `${JSON.stringify(
      {
        version: 1,
        hooks: { sessionStart: [{ type: "command", bash: "./scripts/log-session.sh" }] },
      },
      null,
      4,
    )}\n`;

    beforeEach(() => {
      fs.mkdirSync(copilotHooksDir, { recursive: true });
      fs.writeFileSync(userHookFile(), userHookBytes);
    });

    /** @scenario "The user's own Copilot hook files are never touched" */
    it("keeps the user's file byte for byte through install and logout, and logout deletes ours", async () => {
      await runCopilotInstall();
      expect(fs.readFileSync(userHookFile(), "utf8")).toBe(userHookBytes);
      expect(fs.existsSync(path.join(copilotHooksDir, OWNED_HOOK_FILE_NAME))).toBe(true);

      removeTelemetryTargets();

      expect(fs.readFileSync(userHookFile(), "utf8")).toBe(userHookBytes);
      expect(fs.readdirSync(copilotHooksDir)).toEqual(["my-hooks.json"]);
    });
  });

  describe("given a langwatch.json the user wrote that runs our command beside their own hooks", () => {
    const langwatchFile = () => path.join(copilotHooksDir, OWNED_HOOK_FILE_NAME);
    const userBytes = JSON.stringify({
      hooks: {
        sessionStart: [{ bash: "langwatch ingest hook copilot" }, { bash: "echo mine" }],
        preToolUse: [{ bash: "echo guard" }],
      },
    });

    beforeEach(() => {
      fs.mkdirSync(copilotHooksDir, { recursive: true });
      fs.writeFileSync(langwatchFile(), userBytes);
    });

    /** @scenario "A langwatch.json the user wrote around the LangWatch command is never rewritten or removed" */
    it("keeps it byte for byte through install and logout, and logout never lists it", async () => {
      await runCopilotInstall();
      expect(fs.readFileSync(langwatchFile(), "utf8")).toBe(userBytes);

      const copilotTarget = scanTelemetryTargets({ cwd: tmpDir }).find((target) =>
        target.label.startsWith("copilot session hooks"),
      );
      expect(copilotTarget?.present).toBe(false);

      removeTelemetryTargets();
      expect(fs.readFileSync(langwatchFile(), "utf8")).toBe(userBytes);
    });

    /** @scenario "A user's langwatch.json that runs the LangWatch hook is not reported as turning linking off" */
    it("reports the file left alone, never that linking is off or a hook file was added", async () => {
      await runCopilotInstall();

      expect(stdout()).toContain(`~/.copilot/hooks/${OWNED_HOOK_FILE_NAME}`);
      expect(stdout()).toContain("left alone");
      expect(stdout()).not.toContain("will not report their repository or branch");
      expect(stdout()).not.toContain("A LangWatch hook file was added");
    });
  });

  describe("given a langwatch.json the user wrote that runs none of our commands", () => {
    const langwatchFile = () => path.join(copilotHooksDir, OWNED_HOOK_FILE_NAME);

    beforeEach(() => {
      fs.mkdirSync(copilotHooksDir, { recursive: true });
      fs.writeFileSync(
        langwatchFile(),
        JSON.stringify({ hooks: { preToolUse: [{ bash: "echo guard" }] } }),
      );
    });

    /** @scenario "The copilot ingestion install reports the user's langwatch.json it left alone" */
    it("reports the file left alone and linking off, never that a hook file was added", async () => {
      await runCopilotInstall();

      expect(stdout()).toContain(
        `~/.copilot/hooks/${OWNED_HOOK_FILE_NAME} is not a LangWatch file, so it was left alone`,
      );
      expect(stdout()).toContain("will not report their repository or branch");
      expect(stdout()).not.toContain("A LangWatch hook file was added");
    });
  });
});

describe("the grok ingestion install", () => {
  /** LangWatch's file, in the Claude Code shape Grok loads. */
  const grokGroup = {
    hooks: [{ type: "command", command: "langwatch ingest hook grok", timeout: 10 }],
  };
  const grokFile = () => path.join(grokHooksDir, OWNED_HOOK_FILE_NAME);

  describe("given a Grok hooks folder without the LangWatch file", () => {
    /** @scenario Installing grok writes LangWatch's own hook file */
    it("leaves exactly one LangWatch file after two runs, on SessionStart, Stop and SubagentStart", async () => {
      await runGrokInstall();
      await runGrokInstall();

      expect(fs.readdirSync(grokHooksDir)).toEqual([OWNED_HOOK_FILE_NAME]);
      expect(readJson(grokFile())).toEqual({
        hooks: { SessionStart: [grokGroup], Stop: [grokGroup], SubagentStart: [grokGroup] },
      });
    });

    it("mints the key under grok_cli and prints Grok's exports", async () => {
      const { installCommand } = await import("../install.js");
      await installCommand("grok_cli", { json: true });

      expect(mintIngestionKeyMock.mock.calls[0]?.[1]).toBe("grok_cli");
      const report = JSON.parse(stdout());
      expect(report).toMatchObject({ tool: "grok_cli", session_hooks_action: "created" });
      expect(report.env_block).toContain('export GROK_EXTERNAL_OTEL="1"');
    });

    /** @scenario The install says Grok runs the hook only in a trusted folder */
    it("says Grok runs the hook once the folder is trusted", async () => {
      await runGrokInstall();

      expect(stdout()).toContain(`~/.grok/hooks/${OWNED_HOOK_FILE_NAME} session hooks created`);
      expect(stdout()).toContain("once you trust\nthe folder");
      expect(stdout()).not.toContain("--trust");
    });
  });

  describe("given GROK_HOME points at another folder", () => {
    /** @scenario The Grok hook file follows GROK_HOME */
    it("writes the LangWatch file under that folder's hooks directory", async () => {
      const relocated = path.join(tmpDir, "elsewhere", "grok");
      process.env.GROK_HOME = relocated;

      await runGrokInstall();

      expect(fs.readdirSync(path.join(relocated, "hooks"))).toEqual([OWNED_HOOK_FILE_NAME]);
      expect(fs.existsSync(grokHooksDir)).toBe(false);
    });
  });

  describe("given a Grok hooks folder holding a hook file the user wrote", () => {
    const userHookFile = () => path.join(grokHooksDir, "session-start.json");
    const userHookBytes = `${JSON.stringify(
      { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }] } },
      null,
      4,
    )}\n`;

    beforeEach(() => {
      fs.mkdirSync(grokHooksDir, { recursive: true });
      fs.writeFileSync(userHookFile(), userHookBytes);
    });

    /** @scenario The user's own Grok hook files are never touched */
    it("keeps the user's file byte for byte through install and logout, and logout deletes ours", async () => {
      await runGrokInstall();
      expect(fs.readFileSync(userHookFile(), "utf8")).toBe(userHookBytes);
      expect(fs.existsSync(grokFile())).toBe(true);

      removeTelemetryTargets();

      expect(fs.readFileSync(userHookFile(), "utf8")).toBe(userHookBytes);
      expect(fs.readdirSync(grokHooksDir)).toEqual(["session-start.json"]);
    });
  });

  describe("given a langwatch.json in the Grok hooks folder that LangWatch did not write", () => {
    const userBytes = JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./guard.sh" }] }],
      },
    });

    beforeEach(() => {
      fs.mkdirSync(grokHooksDir, { recursive: true });
      fs.writeFileSync(grokFile(), userBytes);
    });

    /** @scenario A langwatch.json LangWatch did not write is never rewritten */
    it("leaves it byte for byte and says Grok sessions will not report their repository", async () => {
      await runGrokInstall();

      expect(fs.readFileSync(grokFile(), "utf8")).toBe(userBytes);
      expect(stdout()).toContain("Grok sessions will not report their repository or branch");
    });
  });

  describe("given the user's langwatch.json runs our hook in a nested handler beside their own", () => {
    const userBytes = JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "langwatch ingest hook grok" }] }],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./guard.sh" }] }],
      },
    });

    beforeEach(() => {
      fs.mkdirSync(grokHooksDir, { recursive: true });
      fs.writeFileSync(grokFile(), userBytes);
    });

    /** @scenario A langwatch.json LangWatch did not write is never rewritten */
    it("leaves it byte for byte and reports it runs our hook, not that linking is off", async () => {
      const { installCommand } = await import("../install.js");
      await installCommand("grok_cli", { json: true });

      expect(fs.readFileSync(grokFile(), "utf8")).toBe(userBytes);
      expect(JSON.parse(stdout())).toMatchObject({ session_hooks_action: "user_file_runs_hook" });
    });
  });
});
