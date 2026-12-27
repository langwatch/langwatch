/**
 * Rows written again since a moment. An older version of such a row may be merged away on one
 * server and not on the other, so its key is left out where both servers are compared without it.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { ClickHouseClient, ClickHouseSettings } from "@clickhouse/client";

import { rowsOf } from "./organization-copy.replicas.ts";
import { literal } from "./organization-copy.sql.ts";

/** How many keys may be written again or be new; a partition with more is read as a whole. */
export const MOST_KEYS = 1_000_000;
/** How many keys one statement names. */
const KEYS_AT_ONCE = 50_000;
/** Room for that many keys and versions in the text of a statement. */
const MOST_LETTERS = String(16 * 1_024 * 1_024);

export interface ReplicaContent {
  readonly replica: string;
  readonly rows: number;
  /** A sum of hashes that starts again at 2^64. */
  readonly hash: string;
}

/** One partition on one server, as the statements below read it. */
export interface PartitionRead {
  readonly client: Pick<ClickHouseClient, "query">;
  readonly from: string;
  readonly where: string;
  /** The name of the replica that answers. */
  readonly replica: string;
  /** The hash of a row, the hash of its key alone, and the column whose highest value counts. */
  readonly hash: string;
  readonly key: string;
  readonly version: string;
  readonly params: Record<string, unknown>;
  readonly settings: ClickHouseSettings;
}

type Replicas = Readonly<Record<"source" | "target", number>>;

interface OlderAndUpdated extends ReplicaContent {
  readonly keys: readonly (readonly [key: string, version: string])[];
  readonly versionType: string;
}

/**
 * Whether every older row is the same on all replicas of both servers, but for keys that the source
 * wrote again since, with no lower version. The source alone says which keys those are, and each of
 * its replicas is compared with the whole target without its own ones.
 */
export async function isOlderSameButUpdated({
  source,
  target,
  isOlder,
  held,
  replicas,
}: {
  /** Both with FINAL, so the row that counts says whether its key is an older one. */
  source: PartitionRead;
  target: PartitionRead;
  isOlder: string;
  /** The older rows of each replica of the target. */
  held: readonly ReplicaContent[];
  /** How many of each server have to answer. */
  replicas: Replicas;
}): Promise<boolean> {
  const { client, from, where, replica, hash, key, version, params, settings } = source;
  // The older rows and the newer keys come from one look at the parts.
  const contents = await rowsOf<OlderAndUpdated>({
    client,
    query: `SELECT ${replica} AS replica, toUInt32(countIf(${isOlder})) AS rows,
        toString(sumIf(${hash}, ${isOlder})) AS hash,
        arraySort(groupArrayIf(${MOST_KEYS + 1})((toString(${key}), toString(${version})), NOT (${isOlder}))) AS keys,
        any(toTypeName(${version})) AS versionType
      FROM ${from} WHERE ${where} GROUP BY replica`,
    params,
    settings,
  });
  if (contents.length !== replicas.source || held.length !== replicas.target) return false;
  if (contents.some(({ keys }) => keys.length === 0 || keys.length > MOST_KEYS)) return false;
  const known = new Map<string, readonly ReplicaContent[]>();
  for (const content of contents) {
    const name = JSON.stringify(content.keys);
    const outdated = known.get(name) ?? (await outdatedOn({ target, isOlder, content }));
    known.set(name, outdated);
    const rest = held.map((each) => without({ held: each, outdated }));
    if (!rest.every((each) => isEqual(each, content))) return false;
  }
  return true;
}

/** The target's older rows of the keys written again, where the source has none lower. */
async function outdatedOn({
  target,
  isOlder,
  content: { keys, versionType },
}: {
  target: PartitionRead;
  isOlder: string;
  content: OlderAndUpdated;
}): Promise<ReplicaContent[]> {
  let found: ReplicaContent[] = [];
  for (let from = 0; from < keys.length; from += KEYS_AT_ONCE) {
    const some = keys.slice(from, from + KEYS_AT_ONCE);
    found = addUp([
      ...found,
      ...(await outdatedAmong({ target, isOlder, keys: some, versionType })),
    ]);
  }
  return found;
}

function outdatedAmong({
  target: { client, from, where, replica, hash, key, version, params, settings },
  isOlder,
  keys,
  versionType,
}: Pick<OlderAndUpdated, "keys" | "versionType"> & {
  target: PartitionRead;
  isOlder: string;
}): Promise<ReplicaContent[]> {
  const names = keys.map(([name]) => name);
  const newer = keys.map(([, each]) => literal({ value: each }));
  return rowsOf<ReplicaContent>({
    client,
    query: `SELECT replica, toUInt32(count()) AS rows, toString(sum(row_hash)) AS hash
      FROM (SELECT ${replica} AS replica, toString(${key}) AS name, max(${version}) AS held,
          any(${hash}) AS row_hash
        FROM ${from} WHERE ${where} AND ${isOlder} AND ${key} IN (${names.join(",")})
        GROUP BY replica, name) AS older
      INNER JOIN (SELECT pair.1 AS name, CAST(pair.2, ${literal({ value: versionType })}) AS newer
        FROM (SELECT arrayJoin(arrayZip([${names.map((value) => literal({ value })).join(",")}],
          [${newer.join(",")}])) AS pair)) AS later
      ON older.name = later.name WHERE older.held <= later.newer GROUP BY replica`,
    params,
    settings: { ...settings, max_query_size: MOST_LETTERS },
  });
}

/**
 * Whether the recent rows are the same on all replicas of both servers, but for keys that the
 * source wrote again after a look at its parts. `isNewer` says of a row that it came after it.
 */
export async function isRecentSameButNewer({
  source,
  target,
  isNewer,
  replicas,
}: {
  source: PartitionRead;
  target: PartitionRead;
  isNewer: string;
  replicas: Replicas;
}): Promise<boolean> {
  const contents = await newestOf<{ readonly keys: readonly string[] }>({
    read: source,
    isNewer,
    more: `, groupArrayIf(${MOST_KEYS + 1})(toString(name), is_newer) AS keys`,
  });
  if (contents.length !== replicas.source) return false;
  if (contents.some(({ keys }) => keys.length > MOST_KEYS)) return false;
  const all = await newestOf({ read: target, isNewer: "0", more: "" });
  for (const content of contents) {
    const newer = await newestAmong({ read: target, keys: content.keys });
    const held = all.map((each) => without({ held: each, outdated: newer }));
    // A replica with no recent row sends no line.
    const answered = all.length === replicas.target || content.rows === 0;
    if (!answered || !held.every((each) => isEqual(each, content))) return false;
  }
  return true;
}

/** The newest recent row of each of these keys. */
async function newestAmong({
  read,
  keys,
}: {
  read: PartitionRead;
  keys: readonly string[];
}): Promise<ReplicaContent[]> {
  let found: ReplicaContent[] = [];
  for (let from = 0; from < keys.length; from += KEYS_AT_ONCE) {
    const isNamed = `${read.key} IN (${keys.slice(from, from + KEYS_AT_ONCE).join(",")})`;
    const some = { ...read, where: `${read.where} AND ${isNamed}` };
    found = addUp([...found, ...(await newestOf({ read: some, isNewer: "0", more: "" }))]);
  }
  return found;
}

/** The newest recent row of each key, but for the keys with one that is newer still. */
function newestOf<More = object>({
  read: { client, from, where, replica, hash, key, version, params, settings },
  isNewer,
  more,
}: {
  read: PartitionRead;
  isNewer: string;
  more: string;
}): Promise<(ReplicaContent & More)[]> {
  return rowsOf<ReplicaContent & More>({
    client,
    query: `SELECT replica, toUInt32(countIf(NOT is_newer)) AS rows,
        toString(sumIf(newest, NOT is_newer)) AS hash${more}
      FROM (SELECT ${replica} AS replica, ${key} AS name, argMax(${hash}, ${version}) AS newest,
          max(${isNewer}) AS is_newer
        FROM ${from} WHERE ${where} GROUP BY replica, name)
      GROUP BY replica`,
    params,
    settings: { ...settings, max_query_size: MOST_LETTERS },
  });
}

/** The counts and hashes of each replica, summed: no key is in two of them. */
function addUp(contents: readonly ReplicaContent[]): ReplicaContent[] {
  const sums = new Map<string, ReplicaContent>();
  for (const { replica, rows, hash } of contents) {
    const known = sums.get(replica) ?? { rows: 0, hash: "0" };
    const sum = BigInt.asUintN(64, BigInt(known.hash) + BigInt(hash)).toString();
    sums.set(replica, { replica, rows: known.rows + rows, hash: sum });
  }
  return [...sums.values()];
}

function without({
  held,
  outdated,
}: {
  held: ReplicaContent;
  outdated: readonly ReplicaContent[];
}): Omit<ReplicaContent, "replica"> {
  const gone = outdated.find(({ replica }) => replica === held.replica);
  if (gone === undefined) return held;
  const hash = BigInt.asUintN(64, BigInt(held.hash) - BigInt(gone.hash)).toString();
  return { rows: held.rows - gone.rows, hash };
}

function isEqual(
  one: Omit<ReplicaContent, "replica">,
  other: Omit<ReplicaContent, "replica">,
): boolean {
  return one.rows === other.rows && one.hash === other.hash;
}
