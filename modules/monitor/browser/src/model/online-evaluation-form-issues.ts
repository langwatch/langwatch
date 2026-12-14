/**
 * What stops an online evaluation's save, read from the form: the daily cap as typed, checked by
 * the monitor contract's own rule, and whether any part of the form has an issue. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { monitorDailyCapUsdSchema } from "@langwatch/monitor-contract";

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

/** Everything that stops a save, each on the part of the form it is about. */
export type FormIssues = Readonly<{
  name?: string | undefined;
  query?: string | undefined;
  judge: readonly JudgeIssue[];
  dailyCap?: string | undefined;
  sample?: string | undefined;
}>;

export function hasIssues(issues: FormIssues): boolean {
  return Boolean(
    issues.name || issues.query || issues.dailyCap || issues.sample || issues.judge.length > 0,
  );
}
