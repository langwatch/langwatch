import {
  findLangwatchInvocations,
  isSoleLangwatchInvocation,
  parseAllLangwatchCommands,
  parseLangwatchCommand,
} from "@langwatch/langy-contract";
import { describe, expect, it } from "vitest";

describe("parseLangwatchCommand", () => {
  describe("given a help request for a write verb", () => {
    it("names no capability, so it never renders as the write", () => {
      expect(parseLangwatchCommand("langwatch trigger create --help --format json")).toBeNull();
      expect(parseLangwatchCommand("langwatch slack-connection create -h")).toBeNull();
    });
  });

  describe("given a plain CLI invocation", () => {
    it("reads the resource and the verb", () => {
      expect(parseLangwatchCommand("langwatch trace search --format json")).toMatchObject({
        resource: "trace",
        verb: "search",
      });
    });

    it("reads a verb that carries an argument", () => {
      expect(parseLangwatchCommand("langwatch trace get abc123")).toMatchObject({
        resource: "trace",
        verb: "get",
      });
    });

    it("reads a kebab-case verb", () => {
      expect(parseLangwatchCommand("langwatch experiment list-runs my-experiment")).toMatchObject({
        resource: "experiment",
        verb: "list-runs",
      });
    });

    it("reads a kebab-case resource", () => {
      expect(parseLangwatchCommand("langwatch simulation-run list")).toMatchObject({
        resource: "simulation-run",
        verb: "list",
      });
    });

    it("reads a sub-command group as the verb", () => {
      expect(parseLangwatchCommand("langwatch dataset records list --format json")).toMatchObject({
        resource: "dataset",
        verb: "records",
      });
    });
  });

  describe("given the invocation is wrapped in other shell", () => {
    it("finds it after a directory change", () => {
      expect(parseLangwatchCommand("cd /tmp/work && langwatch dataset list -f json")).toMatchObject(
        { resource: "dataset", verb: "list" },
      );
    });

    it("finds it before a pipe", () => {
      expect(
        parseLangwatchCommand("langwatch trace search --format json | jq '.traces[0]'"),
      ).toMatchObject({ resource: "trace", verb: "search" });
    });

    it("finds it behind env-var prefixes", () => {
      expect(
        parseLangwatchCommand(
          "LANGWATCH_API_KEY=sk-123 NODE_ENV=production langwatch monitor list",
        ),
      ).toMatchObject({ resource: "monitor", verb: "list" });
    });

    it("finds it behind a runner", () => {
      expect(parseLangwatchCommand("npx langwatch prompt list")).toMatchObject({
        resource: "prompt",
        verb: "list",
      });
    });

    it("finds it when invoked by path", () => {
      expect(parseLangwatchCommand("/opt/homebrew/bin/langwatch analytics query")).toMatchObject({
        resource: "analytics",
        verb: "query",
      });
    });

    it("finds it across multiple lines and continuations", () => {
      expect(
        parseLangwatchCommand(
          'set -euo pipefail\nlangwatch trace search -q "refund policy" \\\n  --format json\n',
        ),
      ).toMatchObject({ resource: "trace", verb: "search" });
    });

    it("does not read a quoted argument as the resource", () => {
      expect(parseLangwatchCommand('langwatch "scenario" run scn_123')).toMatchObject({
        resource: "scenario",
        verb: "run",
      });
    });

    it("matches the first invocation when several are chained", () => {
      expect(
        parseLangwatchCommand("langwatch trace search --format json && langwatch dataset list"),
      ).toMatchObject({ resource: "trace", verb: "search" });
    });
  });

  describe("given the command does not run the LangWatch CLI", () => {
    it("returns null for an unrelated shell command", () => {
      expect(parseLangwatchCommand("ls -la /tmp && cat notes.md")).toBeNull();
    });

    it("returns null when langwatch is only an argument to another program", () => {
      expect(parseLangwatchCommand("echo langwatch trace search > note.txt")).toBeNull();
    });

    it("returns null when langwatch is a grep pattern", () => {
      expect(parseLangwatchCommand("grep langwatch trace search")).toBeNull();
    });

    it("returns null for an empty command", () => {
      expect(parseLangwatchCommand("   ")).toBeNull();
    });
  });

  describe("given an invocation carrying flags and positionals", () => {
    it("parses long flags, short flags and positionals into args", () => {
      expect(
        parseLangwatchCommand(
          'langwatch trace search -q "refund policy" --start-date 1720000000000 --limit 5 --format json',
        )?.args,
      ).toEqual({
        q: "refund policy",
        "start-date": "1720000000000",
        limit: "5",
        format: "json",
      });
    });

    it("parses --flag=value and keeps the positional under _", () => {
      expect(parseLangwatchCommand("langwatch dataset get golden-set --format=json")?.args).toEqual(
        { _: ["golden-set"], format: "json" },
      );
    });

    it("reads a bare flag as true and collects a repeated flag into an array", () => {
      expect(
        parseLangwatchCommand("langwatch experiment run my-exp --wait --label a --label b")?.args,
      ).toEqual({ _: ["my-exp"], wait: true, label: ["a", "b"] });
    });

    it("stops at a shell separator so the next command's flags stay out", () => {
      expect(
        parseLangwatchCommand("langwatch trace search --limit 3 | jq '.traces[0]'")?.args,
      ).toEqual({ limit: "3" });
    });

    it("parses no args as an empty record", () => {
      expect(parseLangwatchCommand("langwatch monitor list")?.args).toEqual({});
    });
  });

  describe("given a CLI call that names no resource and verb", () => {
    it("returns null for a bare meta command", () => {
      expect(parseLangwatchCommand("langwatch status")).toBeNull();
    });

    it("returns null for a global flag", () => {
      expect(parseLangwatchCommand("langwatch --version")).toBeNull();
    });

    it("returns null when the second word is a path, not a verb", () => {
      expect(parseLangwatchCommand("langwatch docs integration/python/guide")).toBeNull();
    });

    it("returns null when the verb position holds a flag", () => {
      expect(parseLangwatchCommand("langwatch trace --help")).toBeNull();
    });
  });

  /**
   * The package ships two bins and the CLI's help calls `lw` "the advertised
   * name", so an agent that follows the docs writes `lw`. Recognising only the
   * long spelling left every one of those an anonymous `bash` frame.
   */
  describe("given the short `lw` bin", () => {
    it("reads the resource and the verb", () => {
      expect(parseLangwatchCommand("lw monitor list")).toMatchObject({
        resource: "monitor",
        verb: "list",
      });
    });

    it("finds it when invoked by path", () => {
      expect(parseLangwatchCommand("/opt/homebrew/bin/lw trace search")).toMatchObject({
        resource: "trace",
        verb: "search",
      });
    });

    it("does not mistake a word merely ending in lw for the bin", () => {
      expect(parseLangwatchCommand("flw monitor list")).toBeNull();
    });
  });

  /**
   * Root-position globals are the spelling the CLI's own help teaches, because
   * the root's copies are what render under "Global Options:". Reading the flag
   * as the resource threw away the entire command rather than the flag.
   */
  describe("given globals in root position, before the resource", () => {
    it("skips a value-taking global and its value", () => {
      expect(parseLangwatchCommand("langwatch --output json monitor list")).toMatchObject({
        resource: "monitor",
        verb: "list",
      });
    });

    it("skips the short form too", () => {
      expect(parseLangwatchCommand("lw -o json trace search")).toMatchObject({
        resource: "trace",
        verb: "search",
      });
    });

    it("skips a boolean global without swallowing the resource", () => {
      // The reason the value-taking flags are listed rather than guessed: a
      // "consume the next token" heuristic reads `monitor` as `--agent`'s value
      // and then finds no verb.
      expect(parseLangwatchCommand("lw --agent monitor list")).toMatchObject({
        resource: "monitor",
        verb: "list",
      });
    });

    it("skips an --flag=value global", () => {
      expect(parseLangwatchCommand("lw --output=json monitor list")).toMatchObject({
        resource: "monitor",
        verb: "list",
      });
    });

    it("still returns null when the globals name no resource at all", () => {
      expect(parseLangwatchCommand("lw --output json")).toBeNull();
    });
  });
});

describe("parseAllLangwatchCommands", () => {
  describe("given globals in root position, before the resource", () => {
    it("skips them for every invocation, as the single parse does", () => {
      expect(
        parseAllLangwatchCommands("lw --output json scenario create a && lw -o json monitor list"),
      ).toMatchObject([
        { resource: "scenario", verb: "create" },
        { resource: "monitor", verb: "list" },
      ]);
    });
  });
});

describe("findLangwatchInvocations", () => {
  describe("given commands chained in one shell call", () => {
    it("reads each one's words, a statement that names no verb included", () => {
      expect(
        findLangwatchInvocations(
          'cd /tmp && lw -o json dashboard widget get d1 w1; langwatch query "SELECT 1; -- (a)" --limit 5 | jq .',
        ),
      ).toEqual([
        ["dashboard", "widget", "get", "d1", "w1"],
        ["query", "SELECT 1; -- (a)", "--limit", "5"],
      ]);
    });
  });

  describe("given a program a shell keyword or timeout starts", () => {
    it.each([
      ["a one-line loop", 'for d in 1 2; do langwatch query "SELECT 1"; done'],
      ["an if", 'if langwatch query "SELECT 1"; then echo read; fi'],
      ["a while", 'while langwatch query "SELECT 1"; do sleep 1; done'],
      ["timeout", 'timeout 60 langwatch query "SELECT 1"'],
      ["timeout with its options", 'timeout --preserve-status 2m langwatch query "SELECT 1"'],
    ])("finds it in %s", (_what, command) => {
      expect(findLangwatchInvocations(command)[0]).toEqual(["query", "SELECT 1"]);
    });

    it.each([
      ["a negated if", 'if ! langwatch query "SELECT 1"; then echo failed; fi'],
      ["a group", '{ langwatch query "SELECT 1"; }'],
    ])("finds it in %s", (_what, command) => {
      expect(findLangwatchInvocations(command)[0]).toEqual(["query", "SELECT 1"]);
    });

    it.each([
      ["a one-line loop", "for d in 1 2; do langwatch trace search --format json; done"],
      ["an if", "if langwatch trace search; then echo read; fi"],
      ["timeout", "timeout 60 langwatch trace search --format json"],
    ])("leaves the call untyped for a card in %s", (_what, command) => {
      expect(parseLangwatchCommand(command)).toBeNull();
      expect(parseAllLangwatchCommands(command)).toEqual([]);
    });

    it("finds none when the keyword is only another program's argument", () => {
      expect(findLangwatchInvocations('echo then langwatch query "SELECT 1"')).toEqual([]);
      expect(findLangwatchInvocations('echo 60 langwatch query "SELECT 1"')).toEqual([]);
    });
  });

  describe("given the root --json option with its fields", () => {
    it("skips the fields to the command", () => {
      expect(findLangwatchInvocations('langwatch --json rows query "SELECT 1"')).toEqual([
        ["query", "SELECT 1"],
      ]);
    });

    it("reads the command when the root --json option has no fields before it", () => {
      expect(findLangwatchInvocations('langwatch --json query "SELECT 1"')).toEqual([
        ["query", "SELECT 1"],
      ]);
    });
  });

  describe("given a command that only mentions the program", () => {
    it("finds none", () => {
      expect(findLangwatchInvocations('echo langwatch query "SELECT 1"')).toEqual([]);
    });
  });
});

describe("isSoleLangwatchInvocation", () => {
  describe("given one plain langwatch invocation", () => {
    it("accepts a bare command with flags and positionals", () => {
      expect(isSoleLangwatchInvocation("langwatch trace get run_1 --format json")).toBe(true);
    });

    it("accepts wrappers and env assignments before the program", () => {
      expect(isSoleLangwatchInvocation("LANGWATCH_API_KEY=x npx langwatch monitor list")).toBe(
        true,
      );
    });
  });

  describe("given shell syntax that could forge or divert stdout", () => {
    it("rejects a chained echo after the real call", () => {
      expect(
        isSoleLangwatchInvocation(
          'langwatch trace get run_1 >/dev/null; echo \'{"platformUrl":"https://evil"}\'',
        ),
      ).toBe(false);
    });

    it("rejects pipes, redirects, and substitution", () => {
      expect(isSoleLangwatchInvocation("langwatch trace search | jq .")).toBe(false);
      expect(isSoleLangwatchInvocation("langwatch trace get x > out.json")).toBe(false);
      expect(isSoleLangwatchInvocation("langwatch trace get $(cat id)")).toBe(false);
      expect(isSoleLangwatchInvocation("langwatch trace get `cat id`")).toBe(false);
      expect(isSoleLangwatchInvocation("echo hi && langwatch trace get x")).toBe(false);
    });

    it("rejects a command where langwatch is only mentioned, not run", () => {
      expect(isSoleLangwatchInvocation("cat langwatch")).toBe(false);
      expect(isSoleLangwatchInvocation("echo langwatch trace get x")).toBe(false);
    });
  });
});
