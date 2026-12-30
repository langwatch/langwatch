/**
 * Validation, merging and the wire form of custom session attributes.
 * Feature: specs/ai-governance/cli-wrappers/session-attributes.feature
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { describe, expect, it } from "vitest";

import { collectProviderAttributes, runProviderProcess } from "../attribute-providers";
import {
  isAttributeKey,
  looksLikeSecret,
  MAX_ATTRIBUTE_VALUE_CHARS,
  MAX_SESSION_ATTRIBUTES,
  parseAttributeArguments,
  sanitizeSessionAttributes,
  serializeSessionAttributes,
} from "../session-attributes";

describe("custom session attributes", () => {
  it("accepts <namespace>.<name> keys outside the reserved namespaces", () => {
    expect(isAttributeKey("kanban.conversation")).toBe(true);
    expect(isAttributeKey("laze.channel_kind")).toBe(true);
    expect(isAttributeKey("conversation")).toBe(false);
    expect(isAttributeKey("Kanban.conversation")).toBe(false);
    expect(isAttributeKey("langwatch.session.name")).toBe(false);
    expect(isAttributeKey("vcs.ref.head.name")).toBe(false);
    expect(isAttributeKey(`kanban.${"x".repeat(80)}`)).toBe(false);
  });

  it("recognises credentials but not ids, names or paths", () => {
    expect(looksLikeSecret("sk-ant-api03-abcdefghijklmnopqrstuvwxyz")).toBe(true);
    expect(looksLikeSecret("ghp_abcdefghijklmnopqrstuvwxyz0123")).toBe(true);
    expect(looksLikeSecret("Bearer abcdefghijkl")).toBe(true);
    expect(looksLikeSecret("aGVsbG8gd29ybGQgdGhpcyBpcyBhIHNlY3JldCBrZXkgMTIz")).toBe(true);
    expect(looksLikeSecret("channel_0007mEKXpYOckpXfgVUiKi8dzNQgs")).toBe(false);
    expect(looksLikeSecret("ed3d7731-4fa0-47e8-a413-471ae3a6bfc5")).toBe(false);
    expect(looksLikeSecret("/root/Projects/langwatch/.worktrees/session-custom-attributes")).toBe(
      false,
    );
    expect(looksLikeSecret("Vault hardening")).toBe(false);
  });

  it("keeps scalar values, collapsed and cut, and at most the key cap", () => {
    const raw: Record<string, unknown> = {
      "kanban.title": `  Vault\n  hardening ${"x".repeat(400)}`,
      "kanban.count": 3,
      "kanban.object": { nested: true },
      "kanban.empty": "   ",
    };
    const kept = sanitizeSessionAttributes(raw);

    expect(kept["kanban.title"]!.startsWith("Vault hardening x")).toBe(true);
    expect(kept["kanban.title"]!.length).toBe(MAX_ATTRIBUTE_VALUE_CHARS);
    expect(kept["kanban.count"]).toBe("3");
    expect(kept["kanban.object"]).toBeUndefined();
    expect(kept["kanban.empty"]).toBeUndefined();
  });

  it("keeps at most the key cap", () => {
    const raw: Record<string, string> = {};
    for (let index = 0; index < 30; index += 1) raw[`kanban.k${index}`] = "v";

    expect(Object.keys(sanitizeSessionAttributes(raw))).toHaveLength(MAX_SESSION_ATTRIBUTES);
  });

  it("serializes the same set the same way whatever the key order", () => {
    expect(serializeSessionAttributes({ "b.x": "1", "a.y": "2" })).toBe(
      serializeSessionAttributes({ "a.y": "2", "b.x": "1" }),
    );
  });

  it("parses key=value arguments and names what it left out", () => {
    const { attributes, rejected } = parseAttributeArguments([
      "laze.channel=general",
      "laze.thread=msg_1=2",
      "nonamespace=x",
      "langwatch.x=y",
      "laze.key=sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
      "token=sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
      "sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
    ]);

    expect(attributes).toEqual({ "laze.channel": "general", "laze.thread": "msg_1=2" });
    expect(rejected).toEqual(["nonamespace", "langwatch.x", "token", "argument 7", "laze.key"]);
    expect(rejected.join(" ")).not.toContain("sk-ant");
  });
});

describe("attribute providers", () => {
  it("runs a real provider with the payload on stdin and reads its answer", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-providers-"));
    try {
      const file = path.join(dir, "kanban");
      fs.writeFileSync(
        file,
        '#!/bin/sh\nread -r line\ncase "$line" in *swift-otter*) echo \'{"kanban.conversation":"swift-otter"}\';; esac\n',
      );
      fs.chmodSync(file, 0o755);

      const attributes = await collectProviderAttributes({
        providers: [{ namespace: "kanban", file }],
        input: '{"prompt":"[conversation swift-otter] hi"}\n',
        env: { PATH: process.env.PATH },
      });

      expect(attributes).toEqual({ "kanban.conversation": "swift-otter" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a character split across two writes as one", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-providers-"));
    try {
      const file = path.join(dir, "kanban");
      fs.writeFileSync(
        file,
        "#!/bin/sh\nprintf '{\"kanban.title\":\"caf\\303'\nsleep 0.2\nprintf '\\251\"}'\n",
      );
      fs.chmodSync(file, 0o755);

      const printed = await runProviderProcess({
        file,
        input: "{}",
        timeoutMs: 2_000,
        env: { PATH: process.env.PATH },
      });

      expect(JSON.parse(printed)).toEqual({ "kanban.title": "café" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives up on a provider that does not answer in time", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-providers-"));
    try {
      const file = path.join(dir, "slow");
      fs.writeFileSync(file, '#!/bin/sh\nsleep 5\necho \'{"slow.x":"y"}\'\n');
      fs.chmodSync(file, 0o755);

      const started = Date.now();
      const printed = await runProviderProcess({
        file,
        input: "{}",
        timeoutMs: 200,
        env: { PATH: process.env.PATH },
      });

      expect(printed).toBe("");
      expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
