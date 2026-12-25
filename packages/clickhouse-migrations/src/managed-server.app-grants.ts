/**
 * Takes what a holder of rights on a managed server has too much of, one right at a time. A
 * server refuses one statement for all of them where the administrator lacks any of them.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { type ClickHouseClient, ClickHouseError } from "@clickhouse/client";

export const ACCESS_DENIED = "497";

export function isAccessDenied(error: unknown): boolean {
  return error instanceof ClickHouseError && error.code === ACCESS_DENIED;
}

/** One right as `SHOW GRANTS` prints it, so that `REVOKE` takes the same words. */
interface ShownRight {
  readonly right: string;
  /** `langwatch.*`, or `org_*.*` for every name that starts alike. */
  readonly scope: string;
  readonly isGrantable: boolean;
}

/** The comma between two rights, and not the one between the columns of one right. */
const BETWEEN_RIGHTS = /, (?![^(]*\))/;
const SHOWN_GRANT = /^GRANT (.+?) ON (.+) TO .+?( WITH GRANT OPTION)?$/;

function shownRightsOf(grants: readonly string[]): ShownRight[] {
  return grants.flatMap((grant) => {
    const [, list, scope = "", option] = SHOWN_GRANT.exec(grant) ?? [];
    const rights = list?.split(BETWEEN_RIGHTS) ?? [];
    return rights.map((right) => ({ right, scope, isGrantable: option !== undefined }));
  });
}

/** Whether a scope is the whole database, alone or among others. */
function coversDatabase({ scope, database }: { scope: string; database: string }): boolean {
  const [name = "", table] = scope.split(".");
  if (table !== "*") return false;
  return name.endsWith("*") ? database.startsWith(name.slice(0, -1)) : name === database;
}

function isRead({ right }: { right: string }): boolean {
  return /^SELECT\b/.test(right);
}

/**
 * Takes each right the holder should not have, and answers the reads that stay: those the
 * administrator may not take, and those that hold the read of the database inside them. A right to
 * write that would stay stops the upgrade with the server's own refusal.
 */
export async function takeOneByOne({
  client,
  holder: { name, isRole, wanted },
  database,
  systemTables,
  refusal,
}: {
  client: Pick<ClickHouseClient, "command" | "query">;
  holder: { name: string; isRole: boolean; wanted: readonly string[] };
  database: string;
  /** Those the user may read. */
  systemTables: readonly string[];
  /** What the server said to the one statement for all of them. */
  refusal: unknown;
}): Promise<{ sent: number; left: string[] }> {
  const result = await client.query({
    query: `SHOW GRANTS FOR ${name}`,
    format: "JSONCompactEachRow",
  });
  const grants = (await result.json<string[]>()).flat();
  const isWanted = ({ right, scope }: ShownRight) =>
    scope === `${database}.*`
      ? wanted.includes(right)
      : !isRole && right === "SELECT" && systemTables.some((table) => scope === `system.${table}`);
  const excess = shownRightsOf(grants).filter((each) => each.isGrantable || !isWanted(each));
  // One name can stand for several rights to write, the role's own among them.
  if (isRole && !excess.every(isRead)) throw refusal;
  const statements: { query: string; right: ShownRight }[] = [];
  const left: string[] = [];
  for (const each of excess) {
    const { right, scope, isGrantable } = each;
    const isWider = !isRole && isRead(each) && coversDatabase({ scope, database });
    const isKept = isWanted(each) || isWider;
    const what = `${isKept ? "GRANT OPTION FOR " : ""}${right} ON ${scope}`;
    if (!isKept || isGrantable)
      statements.push({ query: `REVOKE ${what} FROM ${name}`, right: each });
    if (isWider && !isWanted(each)) left.push(`${right} ON ${scope}`);
  }
  let sent = 0;
  // A right taken back on one table of the database is given again with the whole.
  if (grants.some((grant) => grant.startsWith("REVOKE ") && grant.includes(` ON ${database}.`))) {
    await client.command({ query: `GRANT ${wanted.join(", ")} ON ${database}.* TO ${name}` });
    sent += 1;
  }
  for (const { query, right } of statements) {
    try {
      await client.command({ query });
      sent += 1;
    } catch (error) {
      if (!isAccessDenied(error)) throw error;
      if (!isRead(right)) throw refusal;
      left.push(`${right.right} ON ${right.scope}`);
    }
  }
  return { sent, left: [...new Set(left)] };
}
