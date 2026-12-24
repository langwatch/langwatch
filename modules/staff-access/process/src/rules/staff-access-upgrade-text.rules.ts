/**
 * An upgrade error's text as staff may read it: closed-list words, our error names, tenant ids and
 * database codes; any other word is an ellipsis (ADR-202, amendment 2026-12-23).
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import { asKnownErrorType } from "../features/traces/rules/trace-vocabulary.rules.ts";

const WITHHELD = "…";
const MESSAGE_MAX_CHARS = 400;

const words = (text: string): string[] => text.trim().split(/\s+/);

/** What a counted number may measure; a number beside none of these is withheld. */
const UNITS = new Set(
  words(`
    b bytes kb kib mb mib gb gib tb tib ms millisecond milliseconds s sec second seconds minute
    minutes hour hours day days row rows tenant tenants attempt attempts part parts partitions
    process processes connection connections query queries jobs targets steps columns
  `),
);

/** The words our own steps and the databases they call explain a failure with. */
const PLAIN_WORDS = new Set([
  ...UNITS,
  ...words(`
    a abort aborted aborting about access after again all allocate already an and answer answered any api are as at available be been
    because before being below between both but by came can canceled canceling cancelled cannot can't changed check checks
    checkpoint chunk clickhouse client closed code cold column command commit completed concurrent
    configured conflict connect connecting constraint copies copy corrupt could couldn't count
    create cut data database deadline deadlock declared declares default delete deleted denied
    deploy detected did didn't different disconnected disk do does doesn't done down draining due
    depth duplicate during each elapsed empty endpoint ended engine erasure error errors estimated every
    exceeded exceeds exception executed executing exist existing exists exit exited expected expired expression
    fail failed failure failures fetch few field fields file finish finished first flight for foreign found free
    from full function gone got had handle hang has have held hold holds host however hung id identifier image in index
    initialized input insert inserted interrupted internal into invalid invocation is isn't it its job json keeper key
    keys known large last leader lease left length limit limits lock locked long longer longest lost
    made many maximum memory merge merges message migration missing more moved mutation mutations
    name names network neither no node none nor not null number of off older on once one only
    open operation or order organisation organization other out over overcommit own parse parsing
    partition passed pending permission pool postgres postgresql primary prisma privileges progress
    project projection properties protocol queue quorum raft raw reach reached reaches read reading readonly ready
    reason received record records redis refused refuses refusing relation release remote replaced replica
    replicas request required reset resource response resumes retried retries retry returned rewrite
    route routed router routes run running runs same save saved schema serialize server service session set
    setting settings shard shared shut size skipped slow socket some space specified stalled
    started state statement status step still stop stopped storage store stored such syntax system
    table tables target temporarily than that the their them then there these they this time timed
    timeout to together token too took total transaction trying type types unable undefined unavailable
    unexpected unique unknown unreachable unsupported until up update upgrade uri use used user using
    valid value values variable version violates violation wait waited waiting waits was were when where
    which while will with within without work worker would write writer writes writing written
    wrong yet zero http https sql
  `),
]);

/** ClickHouse's own names for the failures a step meets. */
const CLICKHOUSE_NAMES = new Set(
  words(`
    MEMORY_LIMIT_EXCEEDED TIMEOUT_EXCEEDED TOO_MANY_SIMULTANEOUS_QUERIES TOO_MANY_PARTS
    TOO_MANY_ROWS TOO_MANY_BYTES TOO_MANY_ROWS_OR_BYTES TOO_MANY_PARTITIONS TOO_SLOW
    UNKNOWN_TABLE UNKNOWN_IDENTIFIER UNKNOWN_DATABASE UNKNOWN_SETTING NO_SUCH_COLUMN_IN_TABLE
    NOT_FOUND_COLUMN_IN_BLOCK TYPE_MISMATCH ILLEGAL_TYPE_OF_ARGUMENT SYNTAX_ERROR
    CANNOT_PARSE_TEXT CANNOT_PARSE_DATETIME CANNOT_PARSE_INPUT_ASSERTION_FAILED INCORRECT_DATA
    CANNOT_READ_ALL_DATA CANNOT_SCHEDULE_TASK CANNOT_ALLOCATE_MEMORY NOT_ENOUGH_SPACE
    NETWORK_ERROR SOCKET_TIMEOUT ALL_CONNECTION_TRIES_FAILED KEEPER_EXCEPTION
    UNKNOWN_STATUS_OF_INSERT TABLE_IS_READ_ONLY READONLY ACCESS_DENIED AUTHENTICATION_FAILED
    QUOTA_EXCEEDED QUERY_WAS_CANCELLED UNFINISHED ABORTED S3_ERROR CHECKSUM_DOESNT_MATCH
    POTENTIALLY_BROKEN_DATA_PART LOGICAL_ERROR BAD_ARGUMENTS NOT_IMPLEMENTED
  `),
);

const NAMED = new Set(["DB::Exception", "private:", "ClickHouse", "PostgreSQL"]);
const TENANT_ID = /^(?:private:)?(?:project|organization|org)_[0-9A-Za-z]{10,40}$/;
const COUNT = /^\d{1,6}(?:\.\d{1,3})?$/;
const DURATION = /^\d{1,6}(?:\.\d{1,3})?(?:ms|s|m|h)$/;
const CODE = /^\d{1,5}$/;
const CODE_LABELS = new Set(["code", "status", "http"]);

/** From here on the text quotes a statement or a row, so nothing after it is read. */
const QUOTED_TAIL =
  /(?:\b(?:SELECT|INSERT\s+INTO|ALTER\s+TABLE|CREATE\s+TABLE|DELETE\s+FROM|UPDATE)\s|\bparsed text\b|\bbefore:|\bRow \d+:|\bDETAIL:|\bIn scope\b|\bquery:)[\s\S]*$/;
/** A quoted stretch is a value whatever its words are, unless it is a name we know. */
const QUOTED = /"[^"]*"|`[^`]*`|(?<!\w)'[^']*'(?!\w)/g;
/** A quote the text never closes, once every closed one is gone. */
const UNCLOSED = /(?:["`]|(?<!\w)')[\s\S]*$/;
const OPENERS = new Set("([");
const CLOSERS = new Set(")].,;:!?");

export type CleanedUpgradeText = Readonly<{
  message: string;
  /** How many words the message leaves out. */
  withheldWords: number;
}>;

const isNamed = (word: string): boolean =>
  NAMED.has(word) ||
  CLICKHOUSE_NAMES.has(word) ||
  TENANT_ID.test(word) ||
  (!CODE.test(word) && asKnownErrorType({ value: word }) !== undefined);

function isPlain({ word, previous, next }: { word: string; previous: string; next: string }) {
  const lower = word.toLowerCase();
  if (PLAIN_WORDS.has(lower) || isNamed(word)) return true;
  if (DURATION.test(word)) return true;
  if (CODE.test(word) && CODE_LABELS.has(previous)) return true;
  if (COUNT.test(word)) return UNITS.has(next);
  const parts = lower.split("-");
  if (parts.length === 1) return false;
  return parts.every((part, at) => PLAIN_WORDS.has(part) || isCounted({ parts, at }));
}

const isCounted = ({ parts, at }: { parts: readonly string[]; at: number }): boolean =>
  COUNT.test(parts[at] ?? "") && UNITS.has(parts[at + 1] ?? "");

/** A chunk as the brackets before its word, the word, and the punctuation after it. */
function partsOf(chunk: string): { lead: string; word: string; trail: string } {
  let start = 0;
  let end = chunk.length;
  while (start < end && OPENERS.has(chunk.charAt(start))) start += 1;
  while (end > start && CLOSERS.has(chunk.charAt(end - 1))) end -= 1;
  return { lead: chunk.slice(0, start), word: chunk.slice(start, end), trail: chunk.slice(end) };
}

const bareWord = (chunk: string): string => partsOf(chunk).word.toLowerCase();

/** The text without its quoted values: a known name loses its quotes, all else is withheld. */
const withoutValues = (text: string): string =>
  text
    .replace(QUOTED_TAIL, WITHHELD)
    .replace(QUOTED, (quoted) => (isNamed(quoted.slice(1, -1)) ? quoted.slice(1, -1) : WITHHELD))
    .replace(UNCLOSED, WITHHELD);

/** The text with each word outside the closed lists withheld, at most 400 characters. */
export function cleanedUpgradeText({ text }: { text: string }): CleanedUpgradeText {
  const chunks = withoutValues(text)
    .split(/\s+/)
    .filter((chunk) => chunk !== "");
  const kept: string[] = [];
  let withheldWords = 0;
  for (const [index, chunk] of chunks.entries()) {
    const { lead, word, trail } = partsOf(chunk);
    const isKept = isPlain({
      word,
      previous: bareWord(chunks[index - 1] ?? ""),
      next: bareWord(chunks[index + 1] ?? ""),
    });
    if (!isKept) withheldWords += 1;
    if (!isKept && kept.at(-1) === WITHHELD) continue;
    const opening = lead.includes("(") ? "(" : "";
    kept.push(isKept ? `${opening}${word}${trail.replaceAll("]", "")}` : WITHHELD);
  }
  return { message: cut(kept.join(" ")), withheldWords };
}

function cut(message: string): string {
  if (message.length <= MESSAGE_MAX_CHARS) return message;
  const fitting = message.slice(0, MESSAGE_MAX_CHARS - WITHHELD.length - 1);
  return `${fitting.slice(0, fitting.lastIndexOf(" "))} ${WITHHELD}`;
}

const CLICKHOUSE_CODE = /(?:^|\s)Code: (\d{1,4})\./;
const CLICKHOUSE_NAME = /\(([A-Z][A-Z0-9_]+)\)/g;
/** Where ClickHouse ends its error, after any statement it quoted: ". (NAME) (version 25.8)". */
const CLICKHOUSE_CLOSING_NAME = /\. (\([A-Z][A-Z0-9_]+\))(?: \(version [^\n]*)?\s*$/;
const PRISMA_CODE = /\bP[1-6]\d{3}\b/;
/** SQLSTATE classes of Postgres; a five-character word of any other class is not one. */
const SQLSTATE =
  /\b(?:SQLSTATE|[Cc]ode)[:= `]{1,4}((?:0[0-9ABFLPZ]|2[1-8BDF]|3[489BDF]|4[024]|5[3-8]|XX)[0-9A-Z]{3})\b/;

/** Prisma quotes a genuine SQLSTATE in backticks, so only the other quotes hold values here. */
const VALUE_QUOTED = /"[^"]*"|(?<!\w)'[^']*'(?!\w)/g;

/**
 * The database's own code in the text, as `<engine>_<code>`; empty when it names none. A quoted
 * value shaped like a code is not one.
 */
export function findDatabaseCodes({ text }: { text: string }): string[] {
  const unquoted = text.replace(VALUE_QUOTED, WITHHELD);
  const diagnostic = unquoted.replace(QUOTED_TAIL, WITHHELD);
  const clickhouse = CLICKHOUSE_CODE.exec(diagnostic)?.[1];
  const closing = clickhouse === undefined ? "" : CLICKHOUSE_CLOSING_NAME.exec(unquoted)?.[1];
  const named = `${diagnostic} ${closing ?? ""}`;
  const names = [...named.matchAll(CLICKHOUSE_NAME)].flatMap(([, name = ""]) =>
    CLICKHOUSE_NAMES.has(name) ? [name] : [],
  );
  const prisma = PRISMA_CODE.exec(diagnostic.replace(QUOTED, WITHHELD))?.[0];
  const postgres = SQLSTATE.exec(diagnostic)?.[1];
  return [
    ...(clickhouse === undefined ? [] : [`clickhouse_${clickhouse}`]),
    ...new Set(names.map((name) => `clickhouse_${name}`)),
    ...(prisma === undefined ? [] : [`prisma_${prisma}`]),
    ...(postgres === undefined ? [] : [`postgres_${postgres}`]),
  ];
}
