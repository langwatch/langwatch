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

/**
 * What every delete and update that a copy or a move sends carries in its condition. It is always
 * true, and it stays in `system.mutations`: a move repeats what the app deleted, never its own.
 */
const OWN_CONDITION = "'langwatch organization copy' != ''";

/** `command`, a `DELETE WHERE` or an `UPDATE ... WHERE`, as one a later move does not repeat. */
export function markedAsOwn({ command }: { command: string }): string {
  if (command.includes(OWN_CONDITION)) return command;
  // The server lists a command in parentheses of its own, and always ends it with the condition.
  const inner = command.startsWith("(") && command.endsWith(")") ? command.slice(1, -1) : command;
  return `${inner} AND ${OWN_CONDITION}`;
}

/** Whether a listed mutation came from a copy or a move. */
export function isOwnMutation({ command }: { command: string }): boolean {
  return command.includes("langwatch organization copy");
}
