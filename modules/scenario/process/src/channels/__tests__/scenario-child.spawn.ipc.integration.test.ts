/**
 * @vitest-environment node
 *
 * A child spawned from source in development keeps the worker's IPC channel: a voice child's
 * nonce and an http child's judge trace reads both travel over it.
 * @see specs/scenarios/pre-compiled-child-process.feature
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ScenarioChildSpawn } from "../scenario-child.spawn.channel.ts";

const CHILD_PACKAGE_ROOT = path.resolve(
  import.meta.dirname,
  "../../../../../../apps/scenario-child",
);

/** Sends one message over IPC when it has a channel, then exits. */
const CHILD_SOURCE = `
const hasIpc: boolean = typeof process.send === "function";
process.send?.({ hasIpc }, () => process.disconnect?.());
`;

describe("ScenarioChildSpawn in development", () => {
  let sourceRoot: string | undefined;

  afterEach(() => {
    if (sourceRoot) fs.rmSync(sourceRoot, { recursive: true, force: true });
  });

  describe("given a child source newer than any bundle", () => {
    /** @scenario "A child spawned from source in development keeps the worker's IPC channel" */
    it("starts a child that can message the worker over IPC", async () => {
      sourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "scenario-child-ipc-"));
      const sourcePath = path.join(sourceRoot, "child.ts");
      fs.writeFileSync(sourcePath, CHILD_SOURCE);
      const config = ScenarioChildSpawn.create().resolve({
        packageRoot: CHILD_PACKAGE_ROOT,
        nodeEnv: "development",
        sourcePath,
        sourceRoots: [sourceRoot],
      });

      const child = spawn(config.command, config.args, {
        stdio: ["pipe", "pipe", "pipe", "ipc"],
        cwd: CHILD_PACKAGE_ROOT,
      });
      const received = await new Promise<unknown>((resolve) => {
        child.once("message", resolve);
        child.once("exit", () => resolve("exited without a message"));
      });

      expect(config.args).toContain(sourcePath);
      expect(received).toEqual({ hasIpc: true });
    });
  });
});
