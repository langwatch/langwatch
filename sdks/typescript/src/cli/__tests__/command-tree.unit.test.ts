/**
 * sdks/typescript/cli-commands.json is the CLI's own command tree, the list the docs check
 * (`go run ./cmd/docscheck`) holds every documented `langwatch …` command against.
 * @see specs/ci/docs-commands-check.feature
 */
import { describe, expect, it } from "vitest";

import { buildProgram } from "../program";
import { commandTree, renderTree } from "./command-tree";

// buildProgram() reads the tsup-injected __CLI_VERSION__ build constant
// (see help-topic.unit.test.ts).
(globalThis as Record<string, unknown>).__CLI_VERSION__ ??= "0.0.0-test";

describe("the command list the docs check reads", () => {
  /** @scenario "The command list stays the CLI's own" */
  it("is the CLI's command tree; run this test with -u after changing a command", async () => {
    const tree = commandTree(buildProgram({ bin: "langwatch" }));

    expect(Object.keys(tree).length).toBeGreaterThan(100);
    await expect(renderTree(tree)).toMatchFileSnapshot("../../../cli-commands.json");
  });
});
