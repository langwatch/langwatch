/**
 * The plugin's manifests, read as both ecosystems read them, since both fail quietly. The allowlist
 * is transcribed from Agent Plugins 1.0.0's closed schema (no network in a unit test).
 * @see https://agent-plugins.org/schemas/1.0.0/plugin.schema.json
 * @see specs/ai-governance/agent-plugin/plugin-package.feature
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

const readJson = (...segments: string[]): Record<string, unknown> =>
  JSON.parse(readFileSync(join(pluginRoot, ...segments), "utf8")) as Record<string, unknown>;

/** The only top-level fields Agent Plugins 1.0.0 permits in `plugin.json`. */
const PORTABLE_MANIFEST_KEYS = [
  "$schema",
  "name",
  "version",
  "description",
  "author",
  "homepage",
  "repository",
  "license",
  "keywords",
  "extensions",
] as const;

/** The two the specification makes mandatory. */
const PORTABLE_REQUIRED_KEYS = ["$schema", "name"] as const;

/** The only fields the `author` object may carry. */
const PORTABLE_AUTHOR_KEYS = ["name", "email", "url"] as const;

const PORTABLE_SCHEMA_ID = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";

/** Lowercase alphanumerics, hyphens and periods; alphanumeric at both ends. */
const PORTABLE_NAME_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;

const PLUGIN_NAME = "langwatch";

const portable = readJson("plugin.json");
const claudeCode = readJson(".claude-plugin", "plugin.json");
const marketplace = readJson(".claude-plugin", "marketplace.json");
const packageManifest = readJson("package.json");
const hooks = readJson("hooks", "hooks.json");

describe("the plugin manifests", () => {
  describe("given one directory that both ecosystems install", () => {
    /** @scenario "The three manifests agree on the plugin name and version" */
    it("names and versions the plugin identically in all three", () => {
      expect(portable.name).toBe(PLUGIN_NAME);
      expect(claudeCode.name).toBe(PLUGIN_NAME);

      expect(typeof packageManifest.version).toBe("string");
      expect(portable.version).toBe(packageManifest.version);
      expect(claudeCode.version).toBe(packageManifest.version);
    });
  });

  describe("given the Agent Plugins 1.0 schema is closed", () => {
    /** @scenario "The portable manifest carries only keys the Agent Plugins schema allows" */
    it("carries no key outside the allowlist and declares the schema it targets", () => {
      const unexpected = Object.keys(portable).filter(
        (key) => !(PORTABLE_MANIFEST_KEYS as readonly string[]).includes(key),
      );
      expect(unexpected).toEqual([]);

      for (const key of PORTABLE_REQUIRED_KEYS) {
        expect(portable).toHaveProperty(key);
      }
      expect(portable.$schema).toBe(PORTABLE_SCHEMA_ID);
      expect(portable.name as string).toMatch(PORTABLE_NAME_RE);
      expect((portable.name as string).length).toBeLessThanOrEqual(64);
    });

    describe("when it declares an author", () => {
      it("gives it only the fields the schema permits", () => {
        const author = portable.author as Record<string, unknown>;

        const unexpected = Object.keys(author).filter(
          (key) => !(PORTABLE_AUTHOR_KEYS as readonly string[]).includes(key),
        );
        expect(unexpected).toEqual([]);

        for (const value of Object.values(author)) {
          expect(typeof value).toBe("string");
        }
      });
    });
  });

  describe("given a user adding the marketplace from the repository", () => {
    /** @scenario "The marketplace offers the plugin from the repository root" */
    it("offers exactly the one plugin, sourced from the marketplace's own directory", () => {
      expect(marketplace.name).toBe(PLUGIN_NAME);
      expect((marketplace.owner as Record<string, unknown>).name).toBe("LangWatch");

      const plugins = marketplace.plugins as Record<string, unknown>[];
      expect(plugins).toHaveLength(1);
      expect(plugins[0]?.name).toBe(PLUGIN_NAME);
      expect(plugins[0]?.source).toBe("./");
      expect(typeof plugins[0]?.description).toBe("string");
    });
  });
});

describe("the plugin hook configuration", () => {
  describe("given Claude Code loading the plugin", () => {
    /** @scenario "The hooks run the launcher at the start and the end of a session" */
    it("declares the session events and the Bash pre-tool hook, each running the committed launcher under a timeout", () => {
      const events = hooks.hooks as Record<
        string,
        {
          matcher?: string;
          hooks: {
            type: string;
            command: string;
            timeout?: number;
            async?: boolean;
            if?: string;
          }[];
        }[]
      >;

      expect(new Set(Object.keys(events))).toEqual(
        new Set([
          "SessionStart",
          "UserPromptSubmit",
          "PostToolUse",
          "PostToolUseFailure",
          "Stop",
          "SessionEnd",
        ]),
      );

      const commandsOf = (event: string): string[] =>
        (events[event] ?? []).flatMap((group) => group.hooks.map((hook) => hook.command));

      for (const groups of Object.values(events)) {
        expect(groups).toHaveLength(1);
        for (const entry of groups[0]?.hooks ?? []) {
          expect(entry.type).toBe("command");
          // The plugin root is quoted so a path with spaces survives the
          // shell, the argument names the hook event the launcher maps to a
          // CLI command, and `|| true` keeps a shell-level failure from ever
          // reaching the session.
          expect(entry.command).toMatch(
            /^node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/launch\.mjs" (session-(context|guidance|end|attributes)|tool-context) \|\| true$/,
          );
          expect(existsSync(join(pluginRoot, "scripts", "launch.mjs"))).toBe(true);
          expect(typeof entry.timeout).toBe("number");
          expect(entry.timeout).toBeGreaterThan(0);
          expect(entry.timeout).toBeLessThanOrEqual(60);
        }
      }

      // Both events report context; guidance is context for the session's
      // start, so the Stop hook stays a single-purpose context reporter.
      expect(commandsOf("SessionStart").map(hookOf)).toEqual([
        "session-context",
        "session-guidance",
      ]);
      expect(commandsOf("Stop").map(hookOf)).toEqual(["session-context"]);
      expect(commandsOf("SessionEnd").map(hookOf)).toEqual(["session-end"]);
      // Every prompt runs it, so it never holds the prompt back.
      expect(commandsOf("UserPromptSubmit").map(hookOf)).toEqual(["session-attributes"]);
      expect(events.UserPromptSubmit![0]!.hooks[0]!.async).toBe(true);
      // Only a Bash call that declares the context runs it, after the call,
      // so it reads the refs that call's own output printed.
      expect(events.PostToolUse![0]!.matcher).toBe("Bash");
      expect(commandsOf("PostToolUse").map(hookOf)).toEqual(["tool-context", "tool-context"]);
      expect(events.PostToolUse![0]!.hooks.map((hook) => hook.if)).toEqual([
        "Bash(langwatch ingest context*)",
        "Bash(lw ingest context*)",
      ]);
      expect(events.PostToolUse![0]!.hooks.every((hook) => hook.async === undefined)).toBe(true);
      // A call that fails after declaring ends in PostToolUseFailure, which carries its output.
      expect(events.PostToolUseFailure).toEqual(events.PostToolUse);
    });
  });
});

/** The hook event name a hooks.json command hands the launcher. */
const hookOf = (command: string): string => /launch\.mjs" (\S+)/.exec(command)?.[1] ?? "";
