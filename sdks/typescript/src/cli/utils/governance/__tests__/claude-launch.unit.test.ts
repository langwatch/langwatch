/**
 * Reading how Claude Code was started for a session off its command line:
 * whether the run keeps a transcript, and which session a fork continues.
 * Feature: specs/ai-governance/cli-wrappers/session-context-hook.feature
 */
import { describe, expect, it } from "vitest";

import { parseClaudeLaunchArgs, readClaudeLaunch } from "../claude-launch";

const PARENT = "7e4be06f-063c-4e16-bf28-112cc2734b3e";

describe("parseClaudeLaunchArgs()", () => {
  describe("given a run that keeps no transcript", () => {
    it("reads it as a helper", () => {
      expect(
        parseClaudeLaunchArgs(["claude", "-p", "--no-session-persistence", "--tools", ""]),
      ).toEqual({ isHelper: true, forkedFrom: null });
    });
  });

  describe("given a fork of a resumed session", () => {
    it.each([
      [["claude", "-p", "--resume", PARENT, "--fork-session"]],
      [["claude", "-p", `--resume=${PARENT}`, "--fork-session"]],
      [["claude", "-p", "--fork-session", "-r", PARENT]],
    ])("names the resumed session as the parent (%j)", (args) => {
      expect(parseClaudeLaunchArgs(args).forkedFrom).toBe(PARENT);
    });
  });

  describe("given a resume without a fork", () => {
    it("names no parent: the session continues under its own id", () => {
      expect(parseClaudeLaunchArgs(["claude", "--resume", PARENT])).toEqual({
        isHelper: false,
        forkedFrom: null,
      });
    });
  });

  describe("given flags written inside the prompt", () => {
    it("ignores everything after a lone --", () => {
      expect(
        parseClaudeLaunchArgs([
          "claude",
          "-p",
          "--",
          "explain --no-session-persistence and --fork-session --resume x",
        ]),
      ).toEqual({ isHelper: false, forkedFrom: null });
    });
  });

  describe("given a resume flag with no session after it", () => {
    it("names no parent", () => {
      expect(parseClaudeLaunchArgs(["claude", "--fork-session", "--resume", "--verbose"])).toEqual({
        isHelper: false,
        forkedFrom: null,
      });
    });
  });
});

describe("readClaudeLaunch()", () => {
  describe("when the session's process is unknown", () => {
    it("reads a plain launch without reading any command line", () => {
      let reads = 0;
      const launch = readClaudeLaunch({
        pid: null,
        readArgs: () => {
          reads++;
          return { args: ["claude", "--no-session-persistence"], exact: true };
        },
      });

      expect(launch).toEqual({ isHelper: false, forkedFrom: null });
      expect(reads).toBe(0);
    });
  });

  describe("when the command line cannot be read", () => {
    it("reads a plain launch, never a helper", () => {
      expect(readClaudeLaunch({ pid: 4242, readArgs: () => null })).toEqual({
        isHelper: false,
        forkedFrom: null,
      });
    });
  });

  describe("when the command line reads", () => {
    it("parses the process's flags", () => {
      const launch = readClaudeLaunch({
        pid: 4242,
        readArgs: (pid) =>
          pid === 4242
            ? {
                args: [
                  "claude",
                  "-p",
                  "--resume",
                  PARENT,
                  "--fork-session",
                  "--no-session-persistence",
                ],
                exact: true,
              }
            : null,
      });

      expect(launch).toEqual({ isHelper: true, forkedFrom: PARENT });
    });
  });

  describe("when argument boundaries were lost", () => {
    const inexact = (line: string) => () => ({ args: line.split(" "), exact: false });

    it("never marks a helper, since a prompt or value can hold the flag", () => {
      const launch = readClaudeLaunch({
        pid: 4242,
        readArgs: inexact("claude --settings /tmp/a --no-session-persistence b.json"),
      });

      expect(launch.isHelper).toBe(false);
    });

    it("still links a fork to the session it resumed", () => {
      const launch = readClaudeLaunch({
        pid: 4242,
        readArgs: inexact(`claude -p --resume ${PARENT} --fork-session --no-session-persistence`),
      });

      expect(launch).toEqual({ isHelper: false, forkedFrom: PARENT });
    });
  });
});
