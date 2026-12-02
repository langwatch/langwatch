import * as readline from "node:readline";

import chalk from "chalk";

import { clearConfig, isLoggedIn, loadConfig } from "@/cli/utils/governance/config";
import { DeviceFlowError, logout as serverRevokeLogout } from "@/cli/utils/governance/device-flow";
import { scanTelemetryTargets } from "@/cli/utils/governance/telemetry-targets";

export interface LogoutOptions {
  /** Skip the confirmation prompt. */
  yes?: boolean;
  /** Remove telemetry wiring but keep the device session on disk. */
  keepCredentials?: boolean;
}

/**
 * Revoke device token, clear config; best-effort local-first.
 * Project key in .env/.LANGWATCH_API_KEY untouched.
 */
const revokeAndClearSession = async (): Promise<void> => {
  const cfg = loadConfig();
  if (!isLoggedIn(cfg)) {
    clearConfig();
    return;
  }
  try {
    // Send every token held so each is invalidated now, not at its expiry.
    // A `login --token` session has only an access token; it is revoked too.
    await serverRevokeLogout(
      { baseUrl: cfg.control_plane_url },
      cfg.refresh_token,
      cfg.access_token,
    );
  } catch (err) {
    const msg = err instanceof DeviceFlowError ? err.message : String(err);
    console.error(chalk.yellow(`warning: server-side revoke failed: ${msg}`));
    console.error(chalk.yellow("Revoke this device on the devices page in LangWatch to finish."));
  }
  clearConfig();
};

const confirmProceed = async (question: string): Promise<boolean> => {
  // Non-interactive logout proceeds: it's an explicit destructive command,
  // so blocking a scripted `langwatch logout` on a prompt would be worse.
  if (!process.stdin.isTTY) return true;
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const ans = await new Promise<string>((resolve) => {
    rl.question(`${question} [Y/n] `, (a) => resolve(a));
  });
  rl.close();
  const norm = ans.trim().toLowerCase();
  return norm === "" || norm === "y" || norm === "yes";
};

/**
 * `langwatch logout`: revokes/clears the device session (unless
 * --keep-credentials) and removes every langwatch-authored telemetry block
 * -- scan, confirm (unless --yes), remove; only marker-bracketed blocks are touched.
 */
export const logoutCommand = async (options: LogoutOptions = {}): Promise<void> => {
  const present = scanTelemetryTargets().filter((t) => t.present);
  const willRevoke = !options.keepCredentials;
  const loggedIn = isLoggedIn(loadConfig());

  if (present.length === 0 && !(willRevoke && loggedIn)) {
    console.log("Nothing to clean up — no telemetry wiring or device session found.");
    return;
  }

  console.log("This will remove:");
  if (willRevoke && loggedIn) {
    console.log("  • the LangWatch device session (~/.langwatch/config.json)");
  }
  for (const t of present) {
    console.log(`  • ${t.label}`);
  }
  console.log();

  if (!options.yes) {
    const ok = await confirmProceed("Proceed?");
    if (!ok) {
      console.log("Aborted. Nothing was changed.");
      return;
    }
  }

  const removed = removeTargets(present);

  if (willRevoke) {
    await revokeAndClearSession();
    if (loggedIn) removed.push("LangWatch device session");
  }

  printRemoved(removed);
};

/** Removes each present block, returning the labels of those actually removed. */
function removeTargets(present: ReturnType<typeof scanTelemetryTargets>): string[] {
  const removed: string[] = [];
  for (const t of present) {
    try {
      if (t.remove()) removed.push(t.label);
    } catch (err) {
      console.log(chalk.yellow(`  ! Couldn't remove ${t.label}: ${(err as Error).message}`));
    }
  }
  return removed;
}

function printRemoved(removed: readonly string[]): void {
  console.log();
  if (removed.length === 0) {
    console.log("Done — nothing needed removing.");
    return;
  }
  console.log(chalk.green("Removed:"));
  for (const label of removed) {
    console.log(chalk.green(`  ✓ ${label}`));
  }
}
