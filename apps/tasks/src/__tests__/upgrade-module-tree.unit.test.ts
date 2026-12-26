/**
 * @see specs/upgrade/upgrade-command.feature
 */
import { SecretsChain } from "@langwatch/secrets";
import { describe, expect, it, vi } from "vitest";

import { resolveTasksConfig, type TaskInput, type TasksDatabase } from "../config.ts";
import { type DeclaredCodeSteps, runUpgradeCommand } from "../upgrade.ts";

vi.mock("../module-task.ts", () => {
  throw new Error("the upgrade command imported the installed modules");
});

function inputWith({ environment }: { environment: Record<string, string> }): TaskInput {
  const database: TasksDatabase = {
    get client(): never {
      throw new Error("no command here reaches the database client");
    },
    sql: { query: async () => ({ rows: [] }) },
    hold: async (run) => run({ signal: new AbortController().signal }),
    close: async () => {},
  };
  return {
    config: resolveTasksConfig({ NODE_ENV: "test", ...environment }),
    connections: { database, redis: null },
    chain: SecretsChain.start({ environment: {} }),
    environment: {},
    signal: new AbortController().signal,
  };
}

describe("the upgrade command's module tree", () => {
  /** @scenario "Only upgrade status and upgrade plan load the installed modules in the tasks process" */
  it("runs the upgrade and lwql-provision without booting the modules, and plan with them", async () => {
    const booted: string[] = [];
    const codeSteps: DeclaredCodeSteps = (use) => {
      booted.push("booted");
      return use({ steps: [] });
    };
    const input = inputWith({ environment: { SKIP_LWQL_PROVISION: "true" } });

    const run = await runUpgradeCommand({ args: [], input, codeSteps, runOnce: async () => 0 });
    const provision = await runUpgradeCommand({ args: ["lwql-provision"], input, codeSteps });
    expect([run, provision]).toEqual([0, 0]);
    expect(booted).toEqual([]);

    const plan = await runUpgradeCommand({
      args: ["plan", "--json"],
      input,
      write: () => {},
      codeSteps,
    });
    expect(plan).toBe(0);
    expect(booted).toEqual(["booted"]);
  });
});
