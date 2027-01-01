import chalk from "chalk";

import { resolveCredentials } from "../../utils/apiKey";
import { commandValidationError } from "../../utils/errorOutput";
import { failSpinnerFromResponse } from "../../utils/failFromResponse";
import type { CommandResult } from "../../utils/output";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";
import { readQuery, refuseFlag } from "../monitors/queryFlags";
import { triggerRequest } from "./triggerRequest";

interface TriggerQueryIssue {
  code: string;
  message: string;
  at?: { line: number; column: number };
}

type UnavailableReason = "value" | "trace_id" | "permission";

type TriggerQueryCheck =
  | {
      valid: true;
      kind: "AUTOMATION" | "ALERT";
      subject: "traces" | "evaluations";
      selections: { text: string; alias: string | null }[];
      matches: { from: string; to: string; traceIds: string[]; hasMore: boolean } | null;
      matchesUnavailable: UnavailableReason | null;
    }
  | { valid: false; issues: TriggerQueryIssue[] };

const UNLISTED = "Its matches cannot be listed.";

const issueLine = ({ message, at }: TriggerQueryIssue): string =>
  `${message}${at ? ` (line ${at.line}, column ${at.column})` : ""}`;

const refusedQuery = (issues: TriggerQueryIssue[]): Error => {
  const message = issues.map(issueLine).join("\n");
  return Object.assign(
    new Error(message),
    commandValidationError(message, { fields: ["query"], issues }),
  );
};

const WHY_UNLISTED: Record<UnavailableReason, string> = {
  value: "It reads one value, so it is an alert: compare the value with --value-alert.",
  trace_id: "It does not select TraceId as it stands, so its matches cannot be listed.",
  permission:
    "This API key may not read what the query reads, so its matches are not listed. That needs analytics:view, and evaluations:view for a query on evaluations.",
};

/** What the checked query matched lately, or why it lists no traces. */
const matchLines = ({
  matches,
  matchesUnavailable,
}: Extract<TriggerQueryCheck, { valid: true }>): string[] => {
  if (matches === null) {
    return [(matchesUnavailable && WHY_UNLISTED[matchesUnavailable]) ?? UNLISTED];
  }
  if (matches.traceIds.length === 0) return ["It matched no trace in the last 7 days."];
  const shown = `The newest ${matches.traceIds.length} it matched in the last 7 days`;
  return [
    `${shown}${matches.hasMore ? ", of more" : ""}:`,
    ...matches.traceIds.map((traceId) => `  ${chalk.green(traceId)}`),
  ];
};

/**
 * Checks a query before an automation is saved with it: whether a save would take it, and the
 * newest traces it matched. Saves nothing and fires nothing.
 */
export const checkTriggerQueryCommand = async (options: {
  query?: string;
  queryFile?: string;
  monitorId?: string;
}): Promise<CommandResult | void> => {
  const query = readQuery(options) ?? refuseFlag("Pass --query or --query-file", ["query"]);
  const { monitorId } = options;
  await resolveCredentials();
  const spinner = createSpinner("Checking the query...").start();

  let check: TriggerQueryCheck;
  try {
    const response = await triggerRequest({
      path: "/check-query",
      method: "POST",
      body: { query, ...(monitorId === undefined ? {} : { monitorId }) },
    });
    if (!response.ok) {
      await failSpinnerFromResponse({ spinner, response, action: "check the query" });
      process.exit(1);
    }
    check = (await response.json()) as TriggerQueryCheck;
    if (!check.valid) throw refusedQuery(check.issues);
    spinner.succeed("The query can be saved");
  } catch (error) {
    failSpinner({ spinner, error, action: "check the query" });
    process.exit(1);
  }

  const checked = check;
  return {
    data: { query, ...checked },
    table: () => {
      console.log();
      for (const line of matchLines(checked)) console.log(`  ${line}`);
      console.log();
    },
  };
};
