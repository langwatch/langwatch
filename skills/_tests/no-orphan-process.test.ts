import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { createSkillTestWorkDir, removeSkillTestWorkDir } from "./helpers/claude-code-adapter.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillsRoot = path.resolve(__dirname, "..");
const harnessPath = path.join(__dirname, "helpers", "no-orphan-harness.ts");

/**
 * A stand-in for the Claude Code CLI: starts a child, waits (10 s at most) for the
 * adapter's watchdog to exist so the kill lands on a running agent rather than inside
 * the adapter's spawn call, writes both pids, then runs until killed.
 */
function fakeClaudeScript(workingDirectory: string): string {
  return `#!/bin/sh
sleep 600 &
child=$!
tries=0
until pgrep -f "claude-code-watchdog $PPID $$\\$" >/dev/null || [ "$tries" -ge 100 ]; do
  tries=$((tries + 1)); sleep 0.1
done
printf '%s\\n' "$child" > "${workingDirectory}/claude-child.pid"
printf '%s\\n' "$$" > "${workingDirectory}/claude.pid"
while :; do sleep 1; done
`;
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readPid(pidPath: string): number | undefined {
  if (!fs.existsSync(pidPath)) return undefined;
  const pid = Number.parseInt(fs.readFileSync(pidPath, "utf8").trim(), 10);
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

async function waitUntil({
  condition,
  timeoutMs,
  what,
}: {
  condition: () => boolean;
  timeoutMs: number;
  what: string;
}): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${what}`);
}

function killIfRunning(pid: number | undefined): void {
  if (pid === undefined || !isRunning(pid)) return;
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone between the check and the signal.
  }
}

describe("given a test worker is running Claude Code", () => {
  describe("when the worker is killed", () => {
    // The lifecycle guard uses process groups, which Windows does not have.
    /** @scenario "No Claude Code process outlives the test harness" */
    it.skipIf(process.platform === "win32")(
      "stops Claude Code and everything it started",
      async () => {
        const workingDirectory = createSkillTestWorkDir("no-orphan-");
        const binDir = path.join(workingDirectory, "bin");
        fs.mkdirSync(binDir, { recursive: true });
        fs.writeFileSync(path.join(binDir, "claude"), fakeClaudeScript(workingDirectory), {
          mode: 0o755,
        });

        // Node runs the TypeScript harness directly (type stripping); tsx is gone.
        const harness = spawn(process.execPath, [harnessPath, workingDirectory], {
          cwd: skillsRoot,
          stdio: "ignore",
        });

        let claudePid: number | undefined;
        let claudeChildPid: number | undefined;
        try {
          await waitUntil({
            condition: () => {
              claudePid = readPid(path.join(workingDirectory, "claude.pid"));
              claudeChildPid = readPid(path.join(workingDirectory, "claude-child.pid"));
              return claudePid !== undefined && claudeChildPid !== undefined;
            },
            timeoutMs: 120_000,
            what: "the agent to spawn Claude Code",
          });

          expect(isRunning(claudePid as number)).toBe(true);
          expect(isRunning(claudeChildPid as number)).toBe(true);

          harness.kill("SIGKILL");

          await waitUntil({
            condition: () =>
              !isRunning(claudePid as number) && !isRunning(claudeChildPid as number),
            timeoutMs: 30_000,
            what: "Claude Code and its child to stop after the worker was killed",
          });
        } finally {
          harness.kill("SIGKILL");
          killIfRunning(claudeChildPid);
          killIfRunning(claudePid);
          removeSkillTestWorkDir(workingDirectory);
        }
      },
      180_000,
    );
  });
});
