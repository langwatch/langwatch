import chalk from "chalk";

import { resolveControlPlaneUrl } from "@/cli/utils/governance/resolveEndpoint";
import {
  MonitorsApiService,
  type MonitorEstimate,
  type MonitorPrecondition,
  type MonitorQueryDefaults,
  type MonitorQueryDescription,
  type MonitorQueryIssue,
} from "@/client-sdk/services/monitors";

import { resolveCredentials } from "../../utils/apiKey";
import { commandValidationError } from "../../utils/errorOutput";
import type { CommandResult } from "../../utils/output";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";
import {
  isConversationLevel,
  type MonitorQueryFlags,
  readEndRule,
  readLevel,
  readOnlyWhen,
  readQuery,
  readSchedule,
  refuseFlag,
} from "./queryFlags";

type CheckQueryOptions = MonitorQueryFlags & { evaluatorId?: string; sample?: string };

/** The schedule a batch draft is checked under when none is given: the check needs one. */
const CHECKED_SCHEDULE = { cron: "0 0 * * *", timezone: "UTC" };

/** What a check answers: counts and issues, never trace content. */
export interface MonitorQueryCheck {
  valid: boolean;
  level: string;
  query: string;
  variables: string[];
  missingVariables: string[];
  issues: MonitorQueryIssue[];
  /**
   * Null when it could not be counted. The unit only when the platform names it, the cost only
   * with an evaluator, and the model calls only when that evaluator calls a model.
   */
  estimate: CheckedEstimate | null;
}

type CountedEstimate = Extract<MonitorEstimate, { valid: true }>;
type CheckedEstimate = Pick<
  CountedEstimate,
  "window" | "traces" | "matched" | "matchedUnit" | "countedAt"
> &
  Partial<Pick<CountedEstimate, "calls" | "costPerCallUsd" | "costPerDayUsd">> & {
    /** Why there is no cost, when the platform says so. */
    costNote?: string;
  };

/** The engines that call no model: the platform counts their runs as calls all the same. */
const MODEL_FREE_ENGINES = ["code", "query"];

const NO_COST_NOTES: Partial<Record<string, string>> = {
  own_model: "your own decision model is billed by its provider",
  own_unavailable: "this model can't run here",
  hosted_off: "hosted models are off for this organization",
};

const checkedEstimateOf = (
  estimate: CountedEstimate,
  evaluator: MonitorQueryDefaults["evaluator"],
): CheckedEstimate => {
  const { window, traces, matched, matchedUnit, countedAt } = estimate;
  const { calls, costPerCallUsd, costPerDayUsd } = estimate;
  const counted = { window, traces, matched, ...(matchedUnit ? { matchedUnit } : {}), countedAt };
  if (evaluator === null) return counted;
  const callsModel = !MODEL_FREE_ENGINES.includes(evaluator.engine.kind);
  const costNote =
    costPerDayUsd === null ? NO_COST_NOTES[estimate.pricing?.detail ?? ""] : undefined;
  return {
    ...counted,
    ...(callsModel ? { calls } : {}),
    costPerCallUsd,
    costPerDayUsd,
    ...(costNote ? { costNote } : {}),
  };
};

const issueLine = (issue: MonitorQueryIssue): string => {
  const place = issue.at ? ` (line ${issue.at.line}, column ${issue.at.column})` : "";
  return `${issue.field}: ${issue.message}${place}`;
};

const missingFor = (
  reads: NonNullable<MonitorQueryDefaults["evaluator"]>,
  selected: readonly string[],
): string[] => {
  const missing = reads.variables.filter((name) => !selected.includes(name));
  return !reads.needsAll && missing.length < reads.variables.length ? [] : missing;
};

const issuesOf = (
  description: MonitorQueryDescription,
  evaluator: MonitorQueryDefaults["evaluator"],
): MonitorQueryIssue[] => {
  if (!description.valid) return description.issues;
  return evaluator?.engine.kind === "query" ? (description.deterministicIssues ?? []) : [];
};

/** `traces` is counted over one day, whatever window the matches are counted over. */
const TRAFFIC_DAYS = 1;

/** A daily rate, or the count over the window when it comes to less than one a day. */
const rate = (figure: { perDay: number; isAtLeast: boolean }, days: number): string => {
  if (figure.perDay < 1 && !figure.isAtLeast) {
    const count = Math.round(figure.perDay * days);
    return `${count === 0 ? "none" : `about ${count}`} in ${days === 1 ? "the last day" : `${days} days`}`;
  }
  const count = Math.round(figure.perDay).toLocaleString("en-GB");
  return `${figure.isAtLeast ? "at least" : "about"} ${count} a day`;
};

const costOf = (costPerDayUsd: number | null, note: string | undefined): string => {
  if (costPerDayUsd === null) return note ? `unknown, ${note}` : "unknown";
  if (costPerDayUsd > 0 && costPerDayUsd < 0.01) return "under 0.01 USD a day";
  return `about ${costPerDayUsd.toFixed(2)} USD a day`;
};

/** An older platform does not say what it counted. */
const matchedLabel = (unit: CheckedEstimate["matchedUnit"]): string => {
  if (unit === undefined) return "Matched";
  return unit === "conversation" ? "Conversations matched" : "Traces matched";
};

const printEstimate = (estimate: CheckedEstimate): void => {
  const { window, traces, matched, matchedUnit, calls, costPerDayUsd, costNote } = estimate;
  const over = window.days === 1 ? "the last day" : `the last ${window.days} days`;
  console.log(
    `  ${chalk.gray(`${matchedLabel(matchedUnit)}:`)} ${rate(matched, window.days)}, counted over ${over}`,
  );
  console.log(`  ${chalk.gray("Traces in the project:")} ${rate(traces, TRAFFIC_DAYS)}`);
  if (calls) console.log(`  ${chalk.gray("Model calls:")} ${rate(calls, window.days)}`);
  if (costPerDayUsd !== undefined) {
    console.log(`  ${chalk.gray("Cost:")}      ${costOf(costPerDayUsd, costNote)}`);
  }
};

const printCheck = (check: MonitorQueryCheck): void => {
  console.log();
  for (const line of check.query.split("\n")) console.log(`    ${line}`);
  console.log();
  const names = check.variables.map((name) => `{{${name}}}`).join(", ") || "none";
  console.log(`  ${chalk.gray("Variables:")} ${names}`);
  if (check.missingVariables.length > 0) {
    const missing = check.missingVariables.map((name) => `{{${name}}}`).join(", ");
    console.log(
      `  ${chalk.yellow("Missing:")}   the evaluator reads ${missing}. Select ${check.missingVariables.length === 1 ? "it" : "them"} AS that name`,
    );
  }
  if (check.estimate) printEstimate(check.estimate);
  console.log();
};

const refusedQuery = (issues: MonitorQueryIssue[]): Error => {
  const message = issues.map(issueLine).join("\n");
  const fields = issues.map((issue) => issue.field);
  return Object.assign(new Error(message), commandValidationError(message, { fields, issues }));
};

/** What the query is checked against: the written one, or the default of the level. */
const draftOf = async (
  options: CheckQueryOptions,
  { level, service }: { level: string; service: MonitorsApiService },
) => {
  const written = readQuery(options);
  const isConversation = isConversationLevel(level);
  const needsDefaults =
    written === undefined || options.evaluatorId !== undefined || isConversation;
  const defaults = needsDefaults
    ? await service.getDefaults({ level, evaluatorId: options.evaluatorId })
    : null;
  const endRule = readEndRule(options, defaults?.endRule) ?? defaults?.endRule;
  const schedule =
    readSchedule(options, null) ?? (level === "batch" ? CHECKED_SCHEDULE : undefined);
  const draft = {
    level,
    query: written ?? defaults?.query ?? "",
    ...(isConversation && endRule ? { endRule } : {}),
    ...(schedule ? { schedule } : {}),
  };
  return { draft, evaluator: defaults?.evaluator ?? null };
};

const checkQuery = async (
  options: CheckQueryOptions,
  {
    level,
    sample,
    onlyWhen,
    service,
  }: {
    level: string;
    sample: number;
    onlyWhen: MonitorPrecondition[] | undefined;
    service: MonitorsApiService;
  },
): Promise<MonitorQueryCheck> => {
  const { draft, evaluator } = await draftOf(options, { level, service });
  const { query } = draft;
  const description = await service.describeQuery(draft);
  const issues = issuesOf(description, evaluator);
  if (!description.valid || issues.length > 0) throw refusedQuery(issues);

  const variables = description.matchPlan.variables.map((variable) => variable.name);
  const found = {
    level: isConversationLevel(level) ? "conversation" : level,
    query,
    variables,
    missingVariables: evaluator ? missingFor(evaluator, variables) : [],
  };
  const estimate = await service.estimate({
    level: found.level,
    query,
    ...(sample < 1 ? { sample } : {}),
    engine: evaluator?.engine ?? { kind: "query" },
    ...(onlyWhen?.length ? { preconditions: onlyWhen } : {}),
  });
  return estimate.valid
    ? {
        ...found,
        valid: true,
        issues: [],
        estimate: checkedEstimateOf(estimate, evaluator),
      }
    : { ...found, valid: false, issues: estimate.issues, estimate: null };
};

/**
 * Checks a query before it is saved: whether it parses and fits the level, the names it gives the
 * evaluator, and about how many traces or conversations it matched. Saves and runs nothing.
 */
export const checkMonitorQueryCommand = async (
  options: CheckQueryOptions,
): Promise<CommandResult | void> => {
  const level = readLevel(options.level) ?? "trace";
  const sample = options.sample === undefined ? 1 : Number(options.sample);
  if (!(sample > 0 && sample <= 1)) {
    refuseFlag("--sample must be above 0 and at most 1", ["sample"]);
  }
  const onlyWhen = readOnlyWhen(options);

  await resolveCredentials();

  const service = new MonitorsApiService({ endpoint: resolveControlPlaneUrl() });
  const spinner = createSpinner("Checking the query...").start();

  let check: MonitorQueryCheck;
  try {
    check = await checkQuery(options, { level, sample, onlyWhen, service });
    if (check.valid) spinner.succeed("The query can be saved");
    else
      spinner.warn(
        `The query parses but could not be counted: ${check.issues.map(issueLine).join(" ")}`,
      );
  } catch (error) {
    failSpinner({ spinner, error, action: "check the query" });
    process.exit(1);
  }

  return { data: check, table: () => printCheck(check) };
};
