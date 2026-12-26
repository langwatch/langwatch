import chalk from "chalk";

import { resolveControlPlaneUrl } from "@/cli/utils/governance/resolveEndpoint";
import { MonitorsApiService, type MonitorResultsSummaries } from "@/client-sdk/services/monitors";
import { buildRequestHeaders } from "@/internal/api/request-headers";
import { scopedApiKey } from "@/internal/credentialContext";
import { langwatchFetch } from "@/internal/http/langwatchFetch";

import { resolveCredentials } from "../../utils/apiKey.ts";
import { failSpinnerFromResponse } from "../../utils/failFromResponse.ts";
import { formatTable } from "../../utils/formatting.ts";
import type { CommandResult } from "../../utils/output.ts";
import { createSpinner } from "../../utils/spinner.ts";
import { failSpinner } from "../../utils/spinnerError.ts";
import { levelLabel } from "./monitorLines";
import { costLabel, resultLabel } from "./resultLines";

interface MonitorListRow {
  id: string;
  name: string;
  checkType: string;
  enabled: boolean;
  executionMode: string;
  sample: number;
  level?: string;
}

/** The week of each listed monitor, and its row's columns; empty for one without a summary. */
const weekColumns = (summaries: MonitorResultsSummaries, monitorId: string) => {
  const summary = summaries.evaluations.find((candidate) => candidate.monitorId === monitorId);
  if (!summary) return { "Last 7 days": "", Runs: "", Cost: "" };
  const { costHidden } = summaries;
  return {
    "Last 7 days": resultLabel(summary),
    Runs: String(summary.totals.runs),
    Cost: costHidden ? "hidden" : costLabel({ costUsd: summary.totals.costUsd }),
  };
};

/** The listing with each monitor's last seven days under `results`, and what the key hides. */
const withResults = (monitors: MonitorListRow[], summaries: MonitorResultsSummaries) => {
  const { costHidden, contentHidden } = summaries;
  const hidden = { ...(costHidden && { costHidden }), ...(contentHidden && { contentHidden }) };
  return monitors.map((monitor) => {
    const summary = summaries.evaluations.find(({ monitorId }) => monitorId === monitor.id);
    return { ...monitor, results: summary ? { ...summary, ...hidden } : null };
  });
};

const printMonitors = (monitors: MonitorListRow[], summaries?: MonitorResultsSummaries): void => {
  console.log();
  if (monitors.length === 0) {
    console.log(chalk.gray("No monitors found."));
    console.log(chalk.gray("Create one with:"));
    console.log(
      chalk.cyan('  langwatch monitor create "Answers the question" --evaluator-id <id>'),
    );
    return;
  }

  const headers = ["Name", "ID", "Type", "Level", "Mode", "Status", "Sample"];
  formatTable({
    data: monitors.map((m) => ({
      Name: m.name,
      ID: m.id,
      Type: m.checkType,
      Level: levelLabel(m.level ?? "trace"),
      Mode: m.executionMode,
      Status: m.enabled ? chalk.green("enabled") : chalk.gray("disabled"),
      Sample: `${Math.round(m.sample * 100)}%`,
      ...(summaries ? weekColumns(summaries, m.id) : {}),
    })),
    headers: summaries ? [...headers, "Last 7 days", "Runs", "Cost"] : headers,
    colorMap: { Name: chalk.cyan, ID: chalk.green },
  });
  console.log();
};

/**
 * Returns the listing rather than printing it: the output port renders it in
 * whatever format the caller asked for (utils/output.ts).
 */
export const listMonitorsCommand = async (
  options: { results?: boolean } = {},
): Promise<CommandResult | void> => {
  await resolveCredentials();

  const apiKey = scopedApiKey() ?? process.env.LANGWATCH_API_KEY ?? "";
  const endpoint = resolveControlPlaneUrl();

  const spinner = createSpinner("Fetching monitors...").start();

  let monitors: MonitorListRow[];
  let summaries: MonitorResultsSummaries | undefined;
  try {
    const response = await langwatchFetch(`${endpoint}/api/v1/monitors`, {
      headers: buildRequestHeaders({ apiKey }),
    });

    if (!response.ok) {
      await failSpinnerFromResponse({ spinner, response, action: "fetch monitors" });
      process.exit(1);
    }

    monitors = (await response.json()) as MonitorListRow[];
    if (options.results && monitors.length > 0) {
      summaries = await new MonitorsApiService({ endpoint }).getResultsSummary();
    }

    spinner.succeed(`Found ${monitors.length} monitor${monitors.length !== 1 ? "s" : ""}`);
  } catch (error) {
    // No explicit `format`: see traces/search.ts — the preAction hook covers
    // every spelling; the `-f` commander default must not override it.
    failSpinner({ spinner, error, action: "fetch monitors" });
    process.exit(1);
  }

  return {
    data: summaries ? withResults(monitors, summaries) : monitors,
    table: () => printMonitors(monitors, summaries),
  };
};
