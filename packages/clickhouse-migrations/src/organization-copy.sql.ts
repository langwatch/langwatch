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

/** The server lists a command in parentheses of its own. */
function unwrapped(command: string): string {
  return command.startsWith("(") && command.endsWith(")") ? command.slice(1, -1) : command;
}

/** A quoted text, a parenthesis or the word that begins a condition. */
const COMMAND_PARTS = /'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"|[()]|\bWHERE\b/gis;

/** Where the condition of a delete or an update begins; a subquery's own one does not count. */
function conditionStartOf({ command }: { command: string }): number | undefined {
  let depth = 0;
  for (const { 0: part, index } of command.matchAll(COMMAND_PARTS)) {
    if (part === "(") depth += 1;
    if (part === ")") depth -= 1;
    if (depth === 0 && part.toUpperCase() === "WHERE") return index + part.length;
  }
  return undefined;
}

/** The rows a listed delete took, as a condition; undefined for an update, which takes none. */
export function deletedBy({ command }: { command: string }): string | undefined {
  const inner = unwrapped(command);
  // A lightweight delete is listed as an update of the column that hides a row.
  if (!/^\s*(?:DELETE\b|UPDATE\s+`?_row_exists`?\s*=\s*0\b)/i.test(inner)) return undefined;
  const at = conditionStartOf({ command: inner });
  return at === undefined ? "1" : inner.slice(at).trim();
}

/** Whether a delete keeps to one partition, which its condition alone does not say. */
export function isOfOnePartition({ command }: { command: string }): boolean {
  const inner = unwrapped(command);
  return /\bIN\s+PARTITION\b/i.test(inner.slice(0, conditionStartOf({ command: inner })));
}

/**
 * `command` for the rows of the tenants alone, whatever its own condition matches. The tenants are
 * the parameter `tenants`.
 */
export function limitedToTenants({
  command,
  tenantColumn,
}: {
  command: string;
  tenantColumn: string;
}): string {
  const inner = unwrapped(command);
  const at = conditionStartOf({ command: inner });
  if (at === undefined) throw new Error("A delete or an update with no condition is not repeated");
  const [head, condition] = [inner.slice(0, at), inner.slice(at).trim()];
  return `${head} (${condition}) AND ${quoted({ identifier: tenantColumn })} IN {tenants:Array(String)}`;
}

/** `command`, a delete or an update that ends in its condition, as one no later move repeats. */
export function markedAsOwn({ command }: { command: string }): string {
  if (command.includes(OWN_CONDITION)) return command;
  // A command always ends with its condition.
  return `${unwrapped(command)} AND ${OWN_CONDITION}`;
}

/** Whether a listed mutation came from a copy or a move. */
export function isOwnMutation({ command }: { command: string }): boolean {
  return command.includes("langwatch organization copy");
}
