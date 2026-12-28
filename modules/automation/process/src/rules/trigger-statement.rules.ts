/**
 * What a trigger adds to a statement before it runs: conditions on its own WHERE, and for a
 * preview the time of each row. Specs: trigger-query-value-alerts.feature,
 * trigger-match-preview.feature.
 */
import { LWQL_PASS_ROW_TIME_COLUMN } from "@langwatch/analytics-contract";
import {
  TriggerQueryInvalidError,
  type TriggerMatchPlan,
  type TriggerQuerySubject,
} from "@langwatch/automation-contract";

const ROW_TIME: Readonly<Record<TriggerQuerySubject, string>> = {
  traces: "OccurredAt",
  evaluations: "ScheduledAt",
};

/** The statement with each row's time as its last column; a group takes its newest row's. */
export function withRowTime({
  sql,
  subject,
}: {
  sql: string;
  subject: TriggerQuerySubject;
}): string {
  if (sql.includes(LWQL_PASS_ROW_TIME_COLUMN)) {
    throw new TriggerQueryInvalidError({
      issue: "RESERVED_COLUMN",
      message: `it names ${LWQL_PASS_ROW_TIME_COLUMN}, a column the preview adds itself.`,
    });
  }
  const select = findTopLevelKeyword({ sql, keyword: /^SELECT\b/i });
  const from = select?.end ?? 0;
  const next = findTopLevelKeyword({ sql, keyword: /^(?:FROM|PREWHERE|WHERE|GROUP)\b/i, from });
  if (!select || !next) {
    throw new TriggerQueryInvalidError({
      issue: "SELECT_NOT_FOUND",
      message: "its columns could not be found to add the time of each row.",
    });
  }
  const isGrouped = findTopLevelKeyword({ sql, keyword: /^GROUP\b/i, from }) !== undefined;
  const time = isGrouped ? `max(${ROW_TIME[subject]})` : ROW_TIME[subject];
  const columns = sql.slice(0, next.start).trimEnd();
  return `${columns}\n, ${time} AS ${LWQL_PASS_ROW_TIME_COLUMN}\n${sql.slice(next.start)}`;
}

/** ANDs `extra` onto the first condition, found after the top-level WHERE, not in a comment. */
export function withAddedConditions(input: {
  sql: string;
  plan: TriggerMatchPlan;
  extra: string[];
}): string {
  const { sql, plan, extra } = input;
  const first = plan.conditions.find((condition) => !condition.added);
  if (!first) return throwWhereNotFound();
  const at = getFirstConditionAt({ sql, text: first.text });
  const bounded = `${extra.join(" AND ")} AND (${first.text})`;
  return `${sql.slice(0, at)}${bounded}${sql.slice(at + first.text.length)}`;
}

function throwWhereNotFound(): never {
  throw new TriggerQueryInvalidError({
    issue: "WHERE_NOT_FOUND",
    message: "its first condition could not be found after its WHERE to bound it.",
  });
}

/** Where `text` starts after the top-level (PRE)WHERE, past blanks, comments and open parens. */
function getFirstConditionAt({ sql, text }: { sql: string; text: string }): number {
  let at = getTopLevelWhereEnd(sql);
  while (at < sql.length) {
    const next = skipBlank({ sql, index: at });
    if (next !== at) {
      at = next;
      continue;
    }
    if (sql.startsWith(text, at)) return at;
    if (sql[at] !== "(") break;
    at++;
  }
  return throwWhereNotFound();
}

/** The index just past the statement's own (PRE)WHERE keyword, outside strings and comments. */
function getTopLevelWhereEnd(sql: string): number {
  return findTopLevelKeyword({ sql, keyword: /^(?:PRE)?WHERE\b/i })?.end ?? throwWhereNotFound();
}

/** The first `keyword` at or after `from` outside parentheses, strings and comments. */
function findTopLevelKeyword({
  sql,
  keyword,
  from = 0,
}: {
  sql: string;
  keyword: RegExp;
  from?: number;
}): { start: number; end: number } | undefined {
  let depth = 0;
  for (let index = from; index < sql.length;) {
    const skipped = skipQuotedOrComment({ sql, index });
    if (skipped !== index) {
      index = skipped;
      continue;
    }
    depth += DEPTH_STEP[sql[index] ?? ""] ?? 0;
    const found = depth === 0 ? keyword.exec(sql.slice(index)) : null;
    if (found && !/[\w.]/.test(sql[index - 1] ?? "")) {
      return { start: index, end: index + found[0].length };
    }
    index++;
  }
  return undefined;
}

const DEPTH_STEP: Readonly<Record<string, number>> = { "(": 1, ")": -1 };

function skipBlank({ sql, index }: { sql: string; index: number }): number {
  if (/\s/.test(sql[index] ?? "")) return index + 1;
  const char = sql[index];
  return char === "-" || char === "/" ? skipQuotedOrComment({ sql, index }) : index;
}

/** The index past a quoted string, a quoted name or a comment starting at `index`, else `index`. */
function skipQuotedOrComment({ sql, index }: { sql: string; index: number }): number {
  const char = sql[index];
  if (sql.startsWith("--", index)) {
    const end = sql.indexOf("\n", index);
    return end < 0 ? sql.length : end + 1;
  }
  if (sql.startsWith("/*", index)) {
    const end = sql.indexOf("*/", index + 2);
    return end < 0 ? sql.length : end + 2;
  }
  if (char !== "'" && char !== '"' && char !== "`") return index;
  for (let at = index + 1; at < sql.length; at++) {
    if (sql[at] === "\\") at++;
    else if (sql[at] === char && sql[at + 1] === char) at++;
    else if (sql[at] === char) return at + 1;
  }
  return sql.length;
}
