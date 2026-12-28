/**
 * Gives the new server's tables the shape of the old server's: the same partitions and columns. A
 * move finds rows by the partition they are in, so the two must cut a table alike.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";

import { rowsOf, rowsOfReplicas, untilEveryReplicaServes } from "./organization-copy.replicas.ts";
import { quoted } from "./organization-copy.sql.ts";
import type { OrganizationMoveServer } from "./organization-move.server.ts";

/** No list of the organization's tables names one that begins like this. */
const MADE_AGAIN = "_same_shape_";
const SERVES_WITHIN_MS = 60_000;
/** The path and the replica of a replicated table, which only its own statement may name. */
const REPLICA_ARGUMENTS = /(Replicated\w*MergeTree)\('(?:[^'\\]|\\.)*', '(?:[^'\\]|\\.)*'(?:, )?/;
const ENGINE_WITH_ARGUMENTS = /^(\w+)(?:\((.*?)\))? (?:PARTITION BY|PRIMARY KEY|ORDER BY) /;
/** How many servers have a table or a column in the way of one row. */
const REPLICAS_ALIKE =
  "toUInt32(uniqExact(concat(hostName(), ':', toString(serverUUID())))) AS replicas";

interface Column {
  readonly type: string;
  readonly kind: string;
  readonly expression: string;
}

interface Shape {
  /** What decides which rows are one row: a difference here is never brought together. */
  readonly fixed: ReadonlyMap<string, string>;
  readonly partitionKey: string;
  readonly columns: ReadonlyMap<string, Column>;
}

/** The parts of one table that the new server has in another way than the old one. */
export interface ShapeDifference {
  readonly table: string;
  readonly partitionKey: { readonly old: string; readonly now: string } | undefined;
  readonly columns: readonly {
    readonly name: string;
    readonly old: Column;
    readonly now: Column;
  }[];
}

interface Servers {
  /** The server whose tables are never changed. */
  readonly source: OrganizationMoveServer;
  readonly target: OrganizationMoveServer;
}

/** Two servers hold a table in ways that a move cannot bring together. */
export class MoveShapeError extends Error {
  readonly code = "move_tables_differ";

  constructor(reason: string) {
    super(`The two servers do not have the same tables: ${reason}`);
    this.name = "MoveShapeError";
  }
}

/**
 * Makes each differing table of `target` again with the source's partitions and columns. It must be
 * empty on every replica; one with rows, or with another engine or sorting key, stops the move.
 * An aborted `signal` stops it before its next change; what it leaves beside, the next run drops.
 */
export async function alignShapes({
  source,
  target,
  say,
  signal,
}: Servers & {
  say: (line: string) => void;
  signal?: AbortSignal | undefined;
}): Promise<void> {
  signal?.throwIfAborted();
  await dropLeftovers({ target, signal });
  const differences = await shapeDifferences({ source, target });
  for (const difference of differences) {
    await makeAgain({ target, difference, signal });
    say(`Made again on the new server, as the old one has it: ${described(difference)}`);
  }
  if (differences.length > 0) await assertSameShapes({ source, target });
}

/** Says what `alignShapes` would do, and changes nothing. */
export async function sayShapesToAlign({
  source,
  target,
  say,
}: Servers & { say: (line: string) => void }): Promise<void> {
  const tables = (await shapeDifferences({ source, target })).map(({ table }) => table);
  if (tables.length === 0) return;
  const rows = await rowsOfReplicas<{ table: string; replica: string; rows: number }>({
    client: target.client,
    query: `SELECT name AS table, hostName() AS replica, toFloat64(ifNull(total_rows, 0)) AS rows
      FROM ${target.everywhere("system.tables")}
      WHERE database = {database:String} AND has({tables:Array(String)}, name)
      ORDER BY table, replica`,
    params: { database: target.database, tables },
  });
  const filled = rows.filter((each) => each.rows > 0);
  const names = new Set(filled.map(({ table }) => table));
  const empty = tables.filter((table) => !names.has(table));
  if (empty.length > 0) say(`A run first makes again, as they are empty: ${empty.join(", ")}`);
  if (filled.length === 0) return;
  const each = filled.map(({ table, replica, rows: held }) => `${table} (${held} on ${replica})`);
  say(
    `A run stops before it copies, as these tables have another shape and hold rows on the new server: ${each.join(", ")}. Find out where the rows are from, and empty the tables there first`,
  );
}

/** Throws where a table that both servers have is not cut and typed alike. */
export async function assertSameShapes(servers: Servers): Promise<void> {
  const differences = await shapeDifferences(servers);
  if (differences.length > 0) throw new MoveShapeError(differences.map(described).join("; "));
}

/** The tables of both servers that `alignShapes` can bring together; throws for any other. */
export async function shapeDifferences({ source, target }: Servers): Promise<ShapeDifference[]> {
  const there = new Set(await target.movedTables());
  const tables = (await source.movedTables()).filter((table) => there.has(table));
  const old = await shapesOf({ server: source, tables });
  const now = await shapesOf({ server: target, tables });
  const isSame = await sameTextsOn({ client: target.client, old, now });
  return tables.flatMap((table) => {
    const [before, after] = [old.get(table), now.get(table)];
    if (!before || !after) throw new MoveShapeError(`${table} was not read`);
    const difference = differenceOf({ table, before, after, isSame });
    return difference.partitionKey || difference.columns.length > 0 ? [difference] : [];
  });
}

type SameTexts = (one: string, other: string) => boolean;

function differenceOf({
  table,
  before,
  after,
  isSame,
}: {
  table: string;
  before: Shape;
  after: Shape;
  isSame: SameTexts;
}): ShapeDifference {
  for (const [part, value] of before.fixed) {
    const other = after.fixed.get(part) ?? "";
    if (isSame(value, other)) continue;
    throw new MoveShapeError(
      `the ${part} of ${table} is "${value}" on the old server and "${other}" on the new one`,
    );
  }
  const partitionKey = { old: before.partitionKey, now: after.partitionKey };
  const isCutAlike = isSame(partitionKey.old, partitionKey.now);
  if (!isCutAlike && (partitionKey.old === "" || partitionKey.now === "")) {
    throw new MoveShapeError(`${table} has partitions on one of the servers only`);
  }
  const columns = [...before.columns].flatMap(([name, old]) => {
    const now = after.columns.get(name);
    // Whether a column of one server only matters is the copy's to say.
    if (now === undefined || isSameColumn({ old, now, isSame })) return [];
    return [{ name, old, now }];
  });
  return { table, partitionKey: isCutAlike ? undefined : partitionKey, columns };
}

function isSameColumn({ old, now, isSame }: { old: Column; now: Column; isSame: SameTexts }) {
  return old.type === now.type && old.kind === now.kind && isSame(old.expression, now.expression);
}

function described({ table, partitionKey, columns }: ShapeDifference): string {
  const parts = columns.map(
    ({ name, old, now }) => `${name} is ${definitionOf(old)}, was ${definitionOf(now)}`,
  );
  if (partitionKey) parts.unshift(`partitions by ${partitionKey.old}, was ${partitionKey.now}`);
  return `${table} (${parts.join("; ")})`;
}

/** The type and the default of a column, as the statement that makes its table has them. */
function definitionOf({ type, kind, expression }: Column): string {
  return kind === "" ? type : `${type} ${kind} ${expression}`;
}

/** Whether two texts are one expression: versions of the server write some of them differently. */
async function sameTextsOn({
  client,
  old,
  now,
}: {
  client: ClickHouseClient;
  old: ReadonlyMap<string, Shape>;
  now: ReadonlyMap<string, Shape>;
}): Promise<SameTexts> {
  const [before, after] = [textsOf(old), textsOf(now)];
  const unlike = [...before, ...after].filter(
    (text) => text !== "" && !(before.has(text) && after.has(text)),
  );
  const rows =
    unlike.length === 0
      ? []
      : await rowsOf<{ text: string; written: string }>({
          client,
          query: `SELECT arrayJoin({texts:Array(String)}) AS text,
            formatQuerySingleLine(concat('SELECT ', text)) AS written`,
          params: { texts: unlike },
        });
  const written = new Map(rows.map((row) => [row.text, row.written]));
  const writtenOf = (text: string) => written.get(text) ?? text;
  return (one, other) => writtenOf(one) === writtenOf(other);
}

/** The expressions of the tables. An engine is no expression, and is compared as it is. */
function textsOf(shapes: ReadonlyMap<string, Shape>): Set<string> {
  return new Set(
    [...shapes.values()].flatMap(({ fixed, partitionKey, columns }) => [
      ...[...fixed].flatMap(([part, value]) => (part === "engine" ? [] : [value])),
      partitionKey,
      ...[...columns.values()].map(({ expression }) => expression),
    ]),
  );
}

interface TableRow {
  readonly table: string;
  readonly engine: string;
  readonly partitionKey: string;
  readonly sortingKey: string;
  readonly primaryKey: string;
  readonly samplingKey: string;
  readonly replicas: number;
}

interface ColumnRow extends Column {
  readonly table: string;
  readonly name: string;
  readonly replicas: number;
}

/** Each table as every replica has it; one that has it in another way stops the move. */
async function shapesOf({
  server,
  tables,
}: {
  server: OrganizationMoveServer;
  tables: readonly string[];
}): Promise<Map<string, Shape>> {
  const params = { database: server.database, tables: [...tables] };
  const rows = await rowsOfReplicas<TableRow>({
    client: server.client,
    query: `SELECT name AS table, engine_full AS engine, partition_key AS partitionKey,
        sorting_key AS sortingKey, primary_key AS primaryKey, sampling_key AS samplingKey,
        ${REPLICAS_ALIKE}
      FROM ${server.everywhere("system.tables")}
      WHERE database = {database:String} AND has({tables:Array(String)}, name)
      GROUP BY name, engine_full, partition_key, sorting_key, primary_key, sampling_key`,
    params,
  });
  const columns = await rowsOfReplicas<ColumnRow>({
    client: server.client,
    query: `SELECT table, name, type, default_kind AS kind, default_expression AS expression,
        ${REPLICAS_ALIKE}
      FROM ${server.everywhere("system.columns")}
      WHERE database = {database:String} AND has({tables:Array(String)}, table)
      GROUP BY table, name, type, default_kind, default_expression`,
    params,
  });
  const unlike = [...rows, ...columns].find(({ replicas }) => replicas < server.replicas);
  if (unlike) {
    throw new MoveShapeError(
      `not every replica of ${server.database} has ${unlike.table} in the same way`,
    );
  }
  const columnsOf = new Map(rows.map(({ table }): [string, ColumnRow[]] => [table, []]));
  for (const column of columns) columnsOf.get(column.table)?.push(column);
  return new Map(
    rows.map((row) => [row.table, shapeOf({ row, columns: columnsOf.get(row.table) ?? [] })]),
  );
}

function shapeOf({ row, columns }: { row: TableRow; columns: readonly ColumnRow[] }): Shape {
  const engine = withoutReplicaArguments(row.engine);
  const [, name = engine, args = ""] = ENGINE_WITH_ARGUMENTS.exec(engine) ?? [];
  return {
    fixed: new Map([
      ["engine", `${name.replace(/^Replicated/, "")}(${args})`],
      ["sorting key", row.sortingKey],
      ["primary key", row.primaryKey],
      ["sampling key", row.samplingKey],
    ]),
    partitionKey: row.partitionKey,
    columns: new Map(columns.map((column) => [column.name, column])),
  };
}

/** The server makes a path of its own for a table whose statement names none. */
function withoutReplicaArguments(statement: string): string {
  return statement.replace(REPLICA_ARGUMENTS, "$1(");
}

/** Puts an empty table of the right shape in the place of an empty one of another shape. */
async function makeAgain({
  target,
  difference,
  signal,
}: {
  target: OrganizationMoveServer;
  difference: ShapeDifference;
  signal: AbortSignal | undefined;
}): Promise<void> {
  const { table } = difference;
  const beside = `${MADE_AGAIN}${table}`;
  await assertEmpty({ target, table });
  const onCluster = await target.onClusterIn({ database: target.database });
  const [live] = await rowsOf<{ statement: string }>({
    client: target.client,
    query: `SELECT create_table_query AS statement FROM system.tables
      WHERE database = {database:String} AND name = {table:String}`,
    params: { database: target.database, table },
  });
  const definition = redefined({ statement: live?.statement ?? "", difference });
  const exchange = `EXCHANGE TABLES ${target.named(table)} AND ${target.named(beside)}${onCluster}`;
  signal?.throwIfAborted();
  await changeTables({
    target,
    query: `CREATE TABLE ${target.named(beside)}${onCluster} ${definition}`,
  });
  await untilEveryReplicaServes({ server: target, table: beside, withinMs: SERVES_WITHIN_MS });
  signal?.throwIfAborted();
  await changeTables({ target, query: exchange });
  // A row that came in the meantime is in the table that was swapped out. Nothing stops this check.
  await target.flushInserts();
  try {
    await assertEmpty({ target, table: beside });
  } catch (error) {
    await changeTables({ target, query: exchange });
    throw error;
  }
  signal?.throwIfAborted();
  await changeTables({ target, query: `DROP TABLE ${target.named(beside)}${onCluster} SYNC` });
}

/** The table's own definition, so its storage and retention stay, with the old server's shape. */
function redefined({
  statement,
  difference: { table, partitionKey, columns },
}: {
  statement: string;
  difference: ShapeDifference;
}): string {
  const changes = columns.map(({ name, old, now }) => ({
    from: `${quoted({ identifier: name })} ${definitionOf(now)}`,
    to: `${quoted({ identifier: name })} ${definitionOf(old)}`,
  }));
  if (partitionKey) {
    const [from, to] = [`PARTITION BY ${partitionKey.now}`, `PARTITION BY ${partitionKey.old}`];
    changes.push({ from, to });
  }
  const start = statement.indexOf("(");
  if (start === -1) throw new MoveShapeError(`${table} was not read`);
  return changes.reduce(
    (definition, { from, to }) => {
      const pieces = definition.split(from);
      if (pieces.length === 2) return pieces.join(to);
      throw new MoveShapeError(
        `${table} cannot be made again, as its own statement lacks "${from}"`,
      );
    },
    withoutReplicaArguments(statement.slice(start)),
  );
}

/** What an earlier run left between making a table and dropping the one that it replaced. */
async function dropLeftovers({
  target,
  signal,
}: {
  target: OrganizationMoveServer;
  signal: AbortSignal | undefined;
}): Promise<void> {
  const left = await rowsOfReplicas<{ name: string }>({
    client: target.client,
    query: `SELECT DISTINCT name FROM ${target.everywhere("system.tables")}
      WHERE database = {database:String} AND startsWith(name, {prefix:String}) ORDER BY name`,
    params: { database: target.database, prefix: MADE_AGAIN },
  });
  const onCluster = await target.onClusterIn({ database: target.database });
  for (const { name } of left) {
    await assertEmpty({ target, table: name });
    signal?.throwIfAborted();
    await changeTables({ target, query: `DROP TABLE ${target.named(name)}${onCluster} SYNC` });
  }
}

/** Throws unless every replica says that it has the table and that it holds no row. */
async function assertEmpty({
  target,
  table,
}: {
  target: OrganizationMoveServer;
  table: string;
}): Promise<void> {
  const counts = await target.countPerReplica({
    counted: "database = {database:String} AND name = {table:String} AND total_rows = 0",
    from: "system.tables",
    params: { database: target.database, table },
  });
  if (counts.length === target.replicas && counts.every(({ found }) => found === 1)) return;
  throw new MoveShapeError(
    `${table} is not empty on every replica of the new server, so it is not made again`,
  );
}

/** Every replica has the change once this returns, or it throws. */
async function changeTables({
  target,
  query,
}: {
  target: OrganizationMoveServer;
  query: string;
}): Promise<void> {
  await target.client.command({
    query,
    clickhouse_settings: { distributed_ddl_output_mode: "throw" },
  });
}
