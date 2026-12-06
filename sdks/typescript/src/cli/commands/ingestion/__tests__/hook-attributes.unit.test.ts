/**
 * The prompt hook asks the attribute providers where a prompt came from and
 * declares their merged answer for the turn.
 * Feature: specs/ai-governance/cli-wrappers/session-attributes.feature
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it } from "vitest";

import { attributesOf, installHookHarness, NOW, recordOf, SESSION_ID } from "./hook-harness";

const hook = installHookHarness();
const { posted } = hook;

const PROMPT = {
  session_id: SESSION_ID,
  cwd: "/repo/worktrees/review",
  hook_event_name: "UserPromptSubmit",
  prompt: '[conversation swift-otter "Vault hardening"] ok, do it',
};

/** Plants executable providers in a fresh folder and returns it. */
function providersFolder(names: string[]): string {
  const dir = path.join(hook.stateDir, "providers");
  fs.mkdirSync(dir, { recursive: true });
  for (const name of names) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, "#!/bin/sh\n");
    fs.chmodSync(file, 0o755);
  }
  return dir;
}

/** Answers each provider by its file name. */
const answering =
  (answers: Record<string, string>) =>
  async ({ file }: { file: string }) =>
    answers[path.basename(file)] ?? "";

describe("the prompt hook", () => {
  describe("given providers that recognise the prompt", () => {
    /** @scenario "A prompt's attributes come from every installed provider" */
    it("posts one record with their merged attributes at the time the prompt was submitted", async () => {
      const seen: string[] = [];
      await hook.runHook({
        input: PROMPT,
        providersDir: providersFolder(["kanban", "laze"]),
        runProvider: async ({ file, input }) => {
          seen.push(input);
          return answering({
            kanban: '{"kanban.conversation":"swift-otter","kanban.card":"card_1"}',
            laze: "{}",
          })({ file });
        },
      });

      expect(posted).toHaveLength(1);
      expect(recordOf(posted[0]!).timeUnixNano).toBe(`${NOW}000000`);
      const attributes = attributesOf(posted[0]!);
      expect(attributes["session.id"]).toBe(SESSION_ID);
      expect(JSON.parse(attributes["langwatch.session.attributes"]!)).toEqual({
        "kanban.card": "card_1",
        "kanban.conversation": "swift-otter",
      });
      // Declared after the prompt was submitted: the server starts it at that prompt.
      expect(attributes["langwatch.session.attributes.from_prompt"]).toBe("true");
      // Each provider reads the payload exactly as the hook got it.
      expect(seen.map((raw) => JSON.parse(raw).prompt)).toEqual([PROMPT.prompt, PROMPT.prompt]);
      // Only the attributes: the git context is the Stop hook's to report.
      expect(attributes["vcs.repository.name"]).toBeUndefined();
    });

    /** @scenario "A provider cannot declare outside its own namespace" */
    it("drops keys outside the provider's namespace, reserved keys and secrets", async () => {
      await hook.runHook({
        input: PROMPT,
        providersDir: providersFolder(["kanban"]),
        runProvider: answering({
          kanban: JSON.stringify({
            "kanban.conversation": "swift-otter",
            "laze.channel": "general",
            "langwatch.session.name": "spoofed",
            "kanban.token": "sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
            "kanban.nested": { a: 1 },
          }),
        }),
      });

      expect(JSON.parse(attributesOf(posted[0]!)["langwatch.session.attributes"]!)).toEqual({
        "kanban.conversation": "swift-otter",
      });
    });

    /** @scenario "Every prompt declares its set" */
    it("posts the set on every prompt, unchanged or not", async () => {
      const options = {
        input: PROMPT,
        providersDir: providersFolder(["kanban"]),
        runProvider: answering({ kanban: '{"kanban.conversation":"swift-otter"}' }),
      };
      await hook.runHook(options);
      await hook.runHook(options);

      expect(posted).toHaveLength(2);
    });

    /** @scenario "A prompt no provider recognises clears the set" */
    it("declares an empty set after a turn that had attributes", async () => {
      const providersDir = providersFolder(["kanban"]);
      await hook.runHook({
        input: PROMPT,
        providersDir,
        runProvider: answering({ kanban: '{"kanban.conversation":"swift-otter"}' }),
      });
      await hook.runHook({
        input: { ...PROMPT, prompt: "typed in the terminal" },
        providersDir,
        runProvider: answering({ kanban: "not json" }),
      });

      expect(posted).toHaveLength(2);
      expect(attributesOf(posted[1]!)["langwatch.session.attributes"]).toBe("{}");
    });

    it("declares an empty set for a prompt no provider recognises", async () => {
      await hook.runHook({
        input: PROMPT,
        providersDir: providersFolder(["kanban"]),
        runProvider: answering({ kanban: "" }),
      });

      expect(posted).toHaveLength(1);
      expect(attributesOf(posted[0]!)["langwatch.session.attributes"]).toBe("{}");
    });
  });

  describe("given no providers installed", () => {
    /** @scenario "No providers, no cost" */
    it("posts nothing and runs nothing", async () => {
      let runs = 0;
      await hook.runHook({
        input: PROMPT,
        runProvider: async () => {
          runs += 1;
          return "{}";
        },
      });

      expect(posted).toEqual([]);
      expect(runs).toBe(0);
      expect(hook.stdout).toEqual([]);
    });

    it("skips a file that is not executable or not a namespace", async () => {
      const dir = providersFolder(["Kanban-Code"]);
      fs.writeFileSync(path.join(dir, "kanban"), "#!/bin/sh\n", { mode: 0o644 });
      let runs = 0;
      await hook.runHook({
        input: PROMPT,
        providersDir: dir,
        runProvider: async () => {
          runs += 1;
          return '{"kanban.conversation":"x"}';
        },
      });

      expect(runs).toBe(0);
      expect(posted).toEqual([]);
    });
  });
});
