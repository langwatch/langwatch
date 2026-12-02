/**
 * Reading a real process's command line, the default reader the hook hands to
 * readClaudeLaunch: exact on Linux (/proc), split on spaces on macOS (`ps`).
 * Feature: specs/ai-governance/cli-wrappers/session-context-hook.feature
 */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

import { readProcessArgs } from "../claude-launch";

const children: ChildProcess[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const child of children.splice(0)) child.kill("SIGKILL");
});

const isExact = process.platform === "linux";

describe.skipIf(process.platform === "win32")("readProcessArgs()", () => {
  describe("given this test's own process", () => {
    it("reads its command line, exact only on Linux", () => {
      const read = readProcessArgs(process.pid);

      expect(read).not.toBeNull();
      expect(read!.exact).toBe(isExact);
      expect(read!.args.join(" ")).toContain("node");
    });
  });

  describe("given a child started with known arguments", () => {
    it("reads those arguments back", async () => {
      const child = spawn("sleep", ["30"], { stdio: "ignore" });
      children.push(child);
      await once(child, "spawn");

      const read = readProcessArgs(child.pid!);

      expect(read?.args.slice(-2)).toEqual(["sleep", "30"]);
      expect(read?.exact).toBe(isExact);
    });
  });

  describe("given a process that has exited", () => {
    it("answers null", async () => {
      const child = spawn("true", [], { stdio: "ignore" });
      const pid = child.pid!;
      await once(child, "exit");

      expect(readProcessArgs(pid)).toBeNull();
    });
  });
});

describe("readProcessArgs() guards", () => {
  it("answers null for pids that name no user process", () => {
    for (const pid of [0, 1, -4, 1.5, Number.NaN]) {
      expect(readProcessArgs(pid)).toBeNull();
    }
  });

  it("answers null on Windows without running anything", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");

    expect(readProcessArgs(process.pid)).toBeNull();
  });
});
