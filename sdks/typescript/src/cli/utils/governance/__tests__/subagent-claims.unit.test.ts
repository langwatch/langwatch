/**
 * The claim a Claude Code PreToolUse hook leaves for the `langwatch ingest
 * context` call about to run, naming the subagent that runs it.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runsContextDeclaration, takeSubagentClaim, writeSubagentClaim } from "../subagent-claims";

let stateDir: string;

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-subagent-claims-"));
});

afterEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
});

describe("runsContextDeclaration", () => {
  it("matches the declaration alone and inside a compound command", () => {
    expect(runsContextDeclaration("langwatch ingest context")).toBe(true);
    expect(runsContextDeclaration("lw ingest context")).toBe(true);
    expect(runsContextDeclaration("cd /repo/wt && langwatch ingest context 2>&1 | tail -1")).toBe(
      true,
    );
  });

  it("ignores every other command", () => {
    expect(runsContextDeclaration("git status")).toBe(false);
    expect(runsContextDeclaration("langwatch ingest hook claude-code")).toBe(false);
    expect(runsContextDeclaration(undefined)).toBe(false);
  });
});

describe("takeSubagentClaim", () => {
  describe("given no claim was left", () => {
    it("answers null", () => {
      expect(takeSubagentClaim({ stateDir, sessionId: "s1", now: () => 0 })).toBeNull();
    });
  });

  describe("given claims from two threads of one session", () => {
    it("hands them out oldest first, each once", () => {
      writeSubagentClaim({ stateDir, sessionId: "s1", agentId: "agent-a", now: () => 1_000 });
      writeSubagentClaim({ stateDir, sessionId: "s1", now: () => 2_000 });

      const now = () => 3_000;
      expect(takeSubagentClaim({ stateDir, sessionId: "s1", now })).toBe("agent-a");
      expect(takeSubagentClaim({ stateDir, sessionId: "s1", now })).toBe("");
      expect(takeSubagentClaim({ stateDir, sessionId: "s1", now })).toBeNull();
    });
  });

  describe("given a claim another session left", () => {
    it("is not taken by this one", () => {
      writeSubagentClaim({ stateDir, sessionId: "s2", agentId: "agent-a", now: () => 0 });

      expect(takeSubagentClaim({ stateDir, sessionId: "s1", now: () => 0 })).toBeNull();
    });
  });

  describe("given a claim whose command never ran", () => {
    it("drops it once it is stale", () => {
      writeSubagentClaim({ stateDir, sessionId: "s1", agentId: "agent-a", now: () => 0 });

      expect(takeSubagentClaim({ stateDir, sessionId: "s1", now: () => 10 * 60_000 })).toBeNull();
      expect(fs.readdirSync(path.join(stateDir, "subagent-claims", "s1"))).toEqual([]);
    });
  });
});
