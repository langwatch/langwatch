/**
 * The alias a wrapper gives the statement it wraps. ClickHouse reads `q.TraceId` and `q.*` as
 * fields of a result column named `q` before the subquery of that name, so a wrapper never uses a
 * name the statement holds. @see specs/lwql/isolation.feature
 */
export function wrapperAlias({ sql, base }: { sql: string; base: string }): string {
  const words = new Set(sql.match(/\w+/g));
  let alias = base;
  for (let suffix = 2; words.has(alias); suffix++) alias = `${base}_${suffix}`;
  return alias;
}
