import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { buildProgram } from "../program";

(globalThis as Record<string, unknown>).__CLI_VERSION__ ??= "0.0.0-test";

// These guides show the command path first. Check it and the options with the
// real CLI, without running a shell, logging in or changing the organization.
function checkExample(example: string) {
  const args = example.trim().split(/\s+/).slice(1);
  let command = buildProgram();
  while (command.commands.length && args[0] && !args[0].startsWith("-")) {
    const word = args.shift();
    const child = command.commands.find((entry) => entry.name() === word);
    if (!child) throw new Error(`Unknown command: ${word}`);
    command = child;
  }
  if (args.length === 1 && args[0] === "--help") return;
  const { unknown, operands } = command.exitOverride().parseOptions(args);
  if (unknown.length) throw new Error(`Unknown option: ${unknown[0]}`);
  for (const option of command.options) {
    if (option.mandatory && command.getOptionValue(option.attributeName()) === undefined) {
      throw new Error(`Missing option: ${option.flags}`);
    }
  }
  for (const [index, arg] of command.registeredArguments.entries()) {
    if (arg.required && !operands[index]) throw new Error(`Missing argument: ${arg.name()}`);
  }
}

describe("Documented CLI examples", () => {
  /** @scenario "The governance and usage guides use commands and flags the CLI accepts" */
  it("checks each guide against the registered commands", () => {
    for (const page of [
      "ai-governance/cli",
      "ai-governance/control-plane",
      "coding-agents/usage-analytics",
    ]) {
      const doc = readFileSync(resolve(__dirname, "../../../../../docs", page + ".mdx"), "utf8");
      const text = doc.replace(/\\\r?\n/g, " ");
      const examples = [
        ...(text.match(/^langwatch [^#|\n]+/gm) ?? []),
        ...(text.match(/(?<=`)langwatch [^`\n]+(?=`)/g) ?? []),
      ];
      expect(examples.length, page).toBeGreaterThan(0);
      for (const example of examples) {
        expect.soft(() => checkExample(example), `${page}: ${example.trim()}`).not.toThrow();
      }
    }
  });
});
