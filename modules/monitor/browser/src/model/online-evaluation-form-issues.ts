/**
 * What stops an online evaluation's save, read from the form: the daily cap as typed, checked by
 * the monitor contract's own rule, and whether any part of the form has an issue. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { monitorDailyCapUsdSchema, monitorQueryIssueSchema } from "@langwatch/monitor-contract";

import { endRuleIssueOf, type EndRuleIssues } from "./online-evaluation-end-rule.ts";
import type { JudgeIssue } from "./online-evaluation-judge.ts";

/** A daily cap as typed: none, a valid amount, or why it cannot be saved. */
export type DailyCapReading =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "amount"; usd: number }>
  | Readonly<{ kind: "invalid"; message: string }>;

export function readDailyCap(text: string): DailyCapReading {
  const trimmed = text.trim().replace(/^\$/, "");
  if (trimmed.length === 0) return { kind: "none" };
  const usd = Number(trimmed);
  if (!Number.isFinite(usd)) return { kind: "invalid", message: "A daily cap is a dollar amount." };
  const parsed = monitorDailyCapUsdSchema.safeParse(usd);
  if (!parsed.success) {
    return { kind: "invalid", message: parsed.error.issues[0]?.message ?? "Check the daily cap." };
  }
  return { kind: "amount", usd: parsed.data };
}

/**
 * The message of a save the server refused for its query, such as a loop between evaluations
 * (ADR-254); undefined for any other failure, which the host reports.
 */
export function queryRefusalOf(error: unknown): string | undefined {
  const handled = readHandledError(error);
  const issues = monitorQueryIssueSchema.array().safeParse(handled?.meta.issues);
  if (!issues.success) return undefined;
  return issues.data.find((issue) => issue.field === "query")?.message;
}

/** A save the server refused for its end rule, on the control it is about; undefined otherwise. */
export function endRuleRefusalOf(error: unknown): EndRuleIssues | undefined {
  const handled = readHandledError(error);
  const issues = monitorQueryIssueSchema.array().safeParse(handled?.meta.issues);
  if (!issues.success) return undefined;
  const issue = issues.data.find((one) => one.field === "endRule");
  return issue ? endRuleIssueOf(issue) : undefined;
}

/** Everything that stops a save, each on the part of the form it is about. */
export type FormIssues = Readonly<{
  name?: string | undefined;
  query?: string | undefined;
  /** At conversation level, what stops the end rule, on the control it is about. */
  endRule?: EndRuleIssues | undefined;
  judge: readonly JudgeIssue[];
  dailyCap?: string | undefined;
  sample?: string | undefined;
  /** A condition kept from the earlier setup with an empty value or key. */
  conditions?: string | undefined;
}>;

export function hasIssues(issues: FormIssues): boolean {
  return Boolean(
    issues.name ||
    issues.query ||
    issues.endRule ||
    issues.dailyCap ||
    issues.sample ||
    issues.conditions ||
    issues.judge.length > 0,
  );
}
