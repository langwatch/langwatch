/**
 * Reading a Claude Code session's first typed prompt from its transcript,
 * the title the hook puts back when it drops claude's placeholder name.
 * Feature: specs/ai-governance/cli-wrappers/session-context-hook.feature
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readClaudeFirstPromptTitle } from "../claude-transcript-title";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lw-claude-transcript-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const write = (lines: unknown[]): string => {
  const file = join(dir, "session.jsonl");
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n"));
  return file;
};

describe("readClaudeFirstPromptTitle()", () => {
  describe("given a transcript with a typed prompt", () => {
    it("answers the prompt's first line", () => {
      const file = write([
        { type: "queue-operation", operation: "enqueue" },
        { type: "user", message: { role: "user", content: "Make the board refresh\nsecond line" } },
        { type: "user", message: { role: "user", content: "a later prompt" } },
      ]);

      expect(readClaudeFirstPromptTitle(file)).toBe("Make the board refresh");
    });

    it("reads typed text out of a content array", () => {
      const file = write([
        {
          type: "user",
          message: { role: "user", content: [{ type: "text", text: "Review the diff" }] },
        },
      ]);

      expect(readClaudeFirstPromptTitle(file)).toBe("Review the diff");
    });
  });

  describe("given lines that are not the person's words", () => {
    it("skips injected, sidechain, tagged and tool result lines", () => {
      const file = write([
        { type: "user", isMeta: true, message: { role: "user", content: "Caveat: injected" } },
        { type: "user", isSidechain: true, message: { role: "user", content: "subagent brief" } },
        { type: "user", message: { role: "user", content: "<command-name>/clear</command-name>" } },
        {
          type: "user",
          message: {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }],
          },
        },
        { type: "user", message: { role: "user", content: "The real ask" } },
      ]);

      expect(readClaudeFirstPromptTitle(file)).toBe("The real ask");
    });
  });

  describe("given nothing to read", () => {
    it("answers null for no path, a missing file and a torn line", () => {
      expect(readClaudeFirstPromptTitle(undefined)).toBeNull();
      expect(readClaudeFirstPromptTitle(join(dir, "missing.jsonl"))).toBeNull();
      const file = join(dir, "torn.jsonl");
      writeFileSync(file, '{"type":"user","message":{"role":"user","content":"cut');
      expect(readClaudeFirstPromptTitle(file)).toBeNull();
    });
  });
});
