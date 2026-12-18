/**
 * Conditions a trigger adds to a statement before it runs, placed on the statement's own WHERE.
 * Spec: modules/automation/specs/trigger-query-value-alerts.feature.
 */
import { TriggerQueryInvalidError, type TriggerMatchPlan } from "@langwatch/automation-contract";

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
  let depth = 0;
  for (let index = 0; index < sql.length;) {
    const skipped = skipQuotedOrComment({ sql, index });
    if (skipped !== index) {
      index = skipped;
      continue;
    }
    depth += DEPTH_STEP[sql[index] ?? ""] ?? 0;
    const keyword = depth === 0 ? /^(?:PRE)?WHERE\b/i.exec(sql.slice(index)) : null;
    if (keyword && !/\w/.test(sql[index - 1] ?? "")) return index + keyword[0].length;
    index++;
  }
  return throwWhereNotFound();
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
