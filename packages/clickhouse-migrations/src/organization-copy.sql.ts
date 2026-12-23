/**
 * Quoting for the identifiers and strings the copy statements are built from. Spec:
 * specs/private-dataplane/clickhouse-organization-copy.feature
 */
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.]*$/;

export function quoted({ identifier }: { identifier: string }): string {
  if (!IDENTIFIER.test(identifier)) throw new Error(`Refusing the identifier ${identifier}`);
  return `\`${identifier}\``;
}

export function literal({ value }: { value: string }): string {
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}
