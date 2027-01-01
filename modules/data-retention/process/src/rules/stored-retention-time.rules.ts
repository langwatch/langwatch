/**
 * The time a table's rows expire by, read from the table's own definition, so a table no list
 * names is still aged by the column it uses. Pure.
 * Spec: modules/data-retention/specs/stored-retention-count.feature
 */
const DELETE_RULE_TAIL = /\s*\+\s*toIntervalDay\(_retention_days(?:\s*\+\s*(\d+))?\)/;
/** A rule that gives every row the same period; one that only moves rows deletes none. */
const FIXED_RULE_TAIL =
  /\s*\+\s*toInterval\w+\(\d+\)(?!(?:\)|\s*\+\s*toInterval\w+\(\d+\))*\s+(?:TO|RECOMPRESS|GROUP)\b)/;
const PARTITION_FUNCTION =
  /\bto(?:YearWeek|YYYYMM|YYYYMMDD|Monday|StartOfWeek|StartOfMonth|Date)\(/;
/** Column names, calls and literals; anything else is not put back into a statement. */
const PLAIN_EXPRESSION = /^[\w`(),.'/ ]+$/;
const NAME_CHARACTER = /[\w`.]/;

export type StoredRetentionTime = Readonly<{
  /** The SQL expression of a row's time; null when the definition names none. */
  time: string | null;
  hasDeleteRule: boolean;
  /** Days the delete rule waits past a row's own. */
  graceDays: number;
}>;

export function storedRetentionTimeOf({
  engineFull,
  partitionKey,
}: {
  engineFull: string;
  partitionKey: string;
}): StoredRetentionTime {
  const rule = DELETE_RULE_TAIL.exec(engineFull) ?? FIXED_RULE_TAIL.exec(engineFull);
  const ruleTime = rule === null ? "" : operandEndingAt({ sql: engineFull, end: rule.index });
  const graceDays = Number(rule?.[1] ?? 0);
  if (isPlain(ruleTime)) return { time: ruleTime.trim(), hasDeleteRule: true, graceDays };

  const partition = PARTITION_FUNCTION.exec(partitionKey);
  const partitionTime =
    partition === null
      ? ""
      : firstArgumentAt({ sql: partitionKey, start: partition.index + partition[0].length });
  return {
    time: isPlain(partitionTime) ? partitionTime.trim() : null,
    hasDeleteRule: rule !== null,
    graceDays,
  };
}

/** The operand left of `end`: a name, or a call back to its matching bracket. */
function operandEndingAt({ sql, end }: { sql: string; end: number }): string {
  let start = end;
  if (sql[start - 1] === ")") {
    let depth = 0;
    do {
      start -= 1;
      if (sql[start] === ")") depth += 1;
      if (sql[start] === "(") depth -= 1;
    } while (depth > 0 && start > 0);
  }
  while (start > 0 && NAME_CHARACTER.test(sql.charAt(start - 1))) start -= 1;
  return sql.slice(start, end);
}

/** The first argument of the call whose opening bracket ends at `start`. */
function firstArgumentAt({ sql, start }: { sql: string; start: number }): string {
  let depth = 0;
  for (let index = start; index < sql.length; index += 1) {
    const character = sql[index];
    if (depth === 0 && (character === "," || character === ")")) return sql.slice(start, index);
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
  }
  return "";
}

function isPlain(expression: string): boolean {
  return PLAIN_EXPRESSION.test(expression.trim());
}
