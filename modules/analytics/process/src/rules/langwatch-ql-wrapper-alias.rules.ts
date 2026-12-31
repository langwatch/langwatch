/**
 * The alias a wrapper gives the statement it wraps. ClickHouse reads `q.TraceId` and `q.*` as
 * fields of a result column named `q` before the subquery, so a wrapper never uses a name the
 * statement holds, also spelt with an `\x71` escape. @see specs/lwql/isolation.feature
 */
export function wrapperAlias({ sql, base }: { sql: string; base: string }): string {
  const decoded = sql.replace(/\\x([0-9a-f]{2})/gi, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
  const words = new Set([...(sql.match(/\w+/g) ?? []), ...(decoded.match(/\w+/g) ?? [])]);
  let alias = base;
  for (let suffix = 2; words.has(alias); suffix++) alias = `${base}_${suffix}`;
  return alias;
}
