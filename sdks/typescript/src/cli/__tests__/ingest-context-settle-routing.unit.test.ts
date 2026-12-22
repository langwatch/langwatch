/**
 * The fallback a held declaration starts is this CLI run again with hidden options; the argv it
 * spawns must route back to the settle path with the same ref, session and Bash call.
 * @see specs/ai-governance/cli-wrappers/session-context-declare.feature
 */
import type { ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import type * as ContextModule from "../commands/ingestion/context";

const { settleMock, runMock } = vi.hoisted(() => ({ settleMock: vi.fn(), runMock: vi.fn() }));

vi.mock("../commands/ingestion/context.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ContextModule>()),
  settleContextDeclaration: settleMock,
  runContextProcess: runMock,
}));

import { spawnSettle } from "../commands/ingestion/context";
import { buildProgram } from "../program";

// buildProgram() reads the tsup-injected __CLI_VERSION__ build constant.
(globalThis as Record<string, unknown>).__CLI_VERSION__ ??= "0.0.0-test";

describe("the fallback a held declaration starts", () => {
  /** @scenario "The fallback is this CLI run again on the settle path" */
  it("spawns the hidden settle command, which routes to the settle path", async () => {
    const spawned: { file: string; args: readonly string[] }[] = [];
    const fakeSpawn = ((file: string, args: readonly string[]) => {
      spawned.push({ file, args });
      return Object.assign(new EventEmitter(), { unref: () => undefined }) as ChildProcess;
    }) as unknown as typeof spawn;

    spawnSettle({
      ref: "0123456789abcdef",
      sessionId: "session-1",
      callPid: 4242,
      execPath: "/usr/bin/node",
      script: "/opt/langwatch/cli.js",
      spawnImpl: fakeSpawn,
    });

    expect(spawned).toEqual([
      {
        file: "/usr/bin/node",
        args: [
          "/opt/langwatch/cli.js",
          "ingest",
          "context",
          "--settle",
          "0123456789abcdef",
          "--session-id",
          "session-1",
          "--call-pid",
          "4242",
        ],
      },
    ]);
    await buildProgram().parseAsync(["node", "langwatch", ...spawned[0]!.args.slice(1)]);
    expect(runMock).not.toHaveBeenCalled();
    expect(settleMock).toHaveBeenCalledWith({
      ref: "0123456789abcdef",
      sessionId: "session-1",
      callPid: 4242,
    });
  });
});
