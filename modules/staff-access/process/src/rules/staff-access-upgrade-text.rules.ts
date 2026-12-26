/**
 * An upgrade error's text as staff may read it: closed-list words, our error names, tenant ids and
 * database codes, up to the first quoted value or statement (ADR-202, amendment 2026-12-23).
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import { asKnownErrorType } from "../features/traces/rules/trace-vocabulary.rules.ts";

const WITHHELD = "…";
const MESSAGE_MAX_CHARS = 400;
/** How much of a text is read; a cause lies at its start, and a row can run to megabytes. */
const READ_MAX_CHARS = 20_000;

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
    depth duplicate during each elapsed empty endpoint ended engine erasure error errors estimated every execute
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
/** An id as ours are written: 29 characters, opened by the zeros of its timestamp. */
const TENANT_ID = /^(?:private:)?(?:project|organization)_000[0-9A-Za-z]{26}$/;
const COUNT = /^\d{1,6}(?:\.\d{1,3})?$/;
const DURATION = /^\d{1,6}(?:\.\d{1,3})?(?:ms|s|m|h)$/;
const HTTP_STATUS = /^[1-5]\d\d$/;
/** The two words before a number that make it an HTTP status. */
const HTTP_LABEL = /(?:^| )(?:http|http status|status code)$/;

/** Where a text can turn to a statement or a row: it is read up to the first of these. */
const STATEMENT_OR_ROW = [
  /\b(?:INSERT|ALTER|CREATE|DELETE|UPDATE|WITH|OPTIMIZE|DROP|MERGE|RENAME|GRANT|EXPLAIN|VALUES|FROM|WHERE)\b/,
  /\b(?:select|truncate)\b/i,
  /\b(?:insert\s+into|merge\s+into|delete\s+from)\b/i,
  /\b(?:alter|create|drop|optimize|rename)\s+(?:(?:or\s+replace|temporary|materialized|unique)\s+)?(?:table|view|index|database|dictionary|function|role|schema)\b/i,
  /\bupdate\s+[\w.]{1,100}\s+set\b/i,
  /\bwith\s+(?:recursive\s+)?[\w.]{1,100}(?:\s*\([\w\s,.]{0,200}\)\s*|\s+)as\b/i,
  /\bfrom\s+[\w.]{1,100}\s+(?:final|join|prewhere|where)\b/i,
  /\b(?:before|context|detail|hint|query|(?<!\.)sql|statement|value|values|(?:line|row)\s+\d+)\s*:/i,
  /\b(?:key|values)\s*\(|\{|=\s*[([]/i,
  /\b(?:at position|failing row|in scope|parsed text|value of)\b/i,
];
/**
 * Text of goose and Prisma that quotes a value whose end is certain: a Go string escapes its own
 * quotes, and Prisma's two log lines are matched whole. It is withheld, and reading goes on.
 */
const TOOL_QUOTES = [
  /(?<=\bfailed to execute SQL query )"(?:[^"\\]|\\.)*"(?=: code: \d{1,4}, message:)/s,
  /^Datasource "[^"\n]*": PostgreSQL database "[^"\n]*", schema "[^"\n]*" at "[^"\n]*"$/m,
  /^Applying migration `[^`\n]*`$/gm,
];
/** How Postgres ends a sentence that names a table, a column or a file; no other ending is read. */
const CAUSE_AFTER_NAME =
  /"(?: (does not exist|already exists|contains null values|violates not-null constraint)|: (No space left on device))$/;
/** Every quote mark, bar the apostrophe inside a word such as "couldn't" or "step's". */
const QUOTE = /(?!(?<=[a-z])'[st]\b)[\p{Quotation_Mark}`´]/giu;
const PRISMA_CALL = /^prisma\.[$\w.]{1,80}\(\)$/;
/** SQLSTATE classes of Postgres; a five-character word of any other class is not one. */
const SQLSTATE = "(?:0[0-9ABFLPZ]|2[0-8BDF]|3[489BDF]|4[024]|5[3-8]|72|F0|HV|P0|XX)[0-9A-Z]{3}";
const WHOLE_SQLSTATE = new RegExp(`^${SQLSTATE}$`);
const OPENERS = new Set("([");
const CLOSERS = new Set(")].,;:!?");

export type CleanedUpgradeText = Readonly<{
  message: string;
  /** How many words the message leaves out. */
  withheldWords: number;
}>;

const isOwnName = (word: string): boolean =>
  NAMED.has(word) || CLICKHOUSE_NAMES.has(word) || TENANT_ID.test(word);

const isNamed = (word: string): boolean =>
  isOwnName(word) || (!/^\d+$/.test(word) && asKnownErrorType({ value: word }) !== undefined);

type WordPlace = Readonly<{ word: string; before: string; next: string; codes: readonly string[] }>;
/** What may be read of a text, and whether any of it was left out after that. */
type SafePart = Readonly<{ safe: string; isStopped: boolean }>;

function isPlain({ word, before, next, codes }: WordPlace): boolean {
  const lower = word.toLowerCase();
  if (PLAIN_WORDS.has(lower)) return true;
  if (isCode({ word, before, codes })) return true;
  if (COUNT.test(word)) return UNITS.has(next);
  if (isNamed(word) || DURATION.test(word)) return true;
  const parts = lower.split("-");
  if (parts.length === 1) return false;
  return parts.every((part, at) => PLAIN_WORDS.has(part) || isCounted({ parts, at }));
}

/** A number is a code as the database prints its own, or as an HTTP status. */
const isCode = ({ word, before, codes }: Omit<WordPlace, "next">): boolean =>
  (codes.includes(word) && before.endsWith("code")) ||
  (HTTP_STATUS.test(word) && HTTP_LABEL.test(before));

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

/**
 * The text up to its first statement, row or quote. Only a quoted tenant id or database name is
 * read past, without its quotes: where any other value ends cannot be told, so none is parsed.
 */
function safePartOf(text: string): SafePart {
  const opening = TOOL_QUOTES.reduce(
    (read, quoted) => read.replace(quoted, WITHHELD),
    text.slice(0, READ_MAX_CHARS),
  );
  const starts = STATEMENT_OR_ROW.map((start) => opening.search(start)).filter((at) => at >= 0);
  const end = Math.min(opening.length, ...starts);
  const statementless = opening.slice(0, end);
  const quote = new RegExp(QUOTE);
  let safe = "";
  let from = 0;
  for (let found = quote.exec(statementless); found; found = quote.exec(statementless)) {
    const [mark] = found;
    safe += statementless.slice(from, found.index);
    const close = statementless.indexOf(mark, quote.lastIndex);
    const value = statementless.slice(quote.lastIndex, close);
    if (close < 0 || !isKnownQuoted({ value, mark, before: safe }))
      return { safe: `${safe} ${WITHHELD}`, isStopped: true };
    safe += value;
    from = close + 1;
    quote.lastIndex = from;
  }
  const rest = `${safe}${statementless.slice(from)}`;
  const isStopped = end < opening.length || text.length > READ_MAX_CHARS;
  return { safe: isStopped ? `${rest} ${WITHHELD}` : rest, isStopped };
}

/** A tenant id, a database's own name, or what Prisma quotes: its call and Postgres's code. */
function isKnownQuoted({ value, mark, before }: { value: string; mark: string; before: string }) {
  if (isOwnName(value)) return true;
  if (mark !== "`") return false;
  return (
    (/(?:^|\s)Invalid $/.test(before) && PRISMA_CALL.test(value)) ||
    (before.endsWith("Raw query failed. Code: ") && WHOLE_SQLSTATE.test(value))
  );
}

/** The safe part with each word outside the closed lists withheld, at most 400 characters. */
export function cleanedUpgradeText({ text }: { text: string }): CleanedUpgradeText {
  const { safe, isStopped } = safePartOf(text);
  const codes = [...findClickhouseCodes(safe), ...findPostgresCodes(safe)];
  const chunks = wordsIn(safe);
  const wordAt = (index: number): string => bareWord(chunks[index] ?? "");
  const kept: string[] = [];
  for (const [index, chunk] of chunks.entries()) {
    const { lead, word, trail } = partsOf(chunk);
    const isKept = isPlain({
      word,
      before: `${wordAt(index - 2)} ${wordAt(index - 1)}`,
      next: wordAt(index + 1),
      codes,
    });
    if (!isKept && kept.at(-1) === WITHHELD) continue;
    const opening = lead.includes("(") ? "(" : "";
    kept.push(isKept ? `${opening}${word}${trail.replaceAll("]", "")}` : WITHHELD);
  }
  const [cause] = findGroups({ pattern: CAUSE_AFTER_NAME, text: text.slice(-200).trimEnd() });
  if (isStopped && cause !== undefined) kept.push(cause);
  const message = cut(kept.join(" "));
  const answered = wordsIn(message).filter((word) => word !== WITHHELD);
  return { message, withheldWords: wordsIn(text).length - answered.length };
}

const wordsIn = (text: string): string[] => text.split(/\s+/).filter((word) => word !== "");

function cut(message: string): string {
  if (message.length <= MESSAGE_MAX_CHARS) return message;
  const fitting = message.slice(0, MESSAGE_MAX_CHARS - WITHHELD.length - 1);
  return `${fitting.slice(0, fitting.lastIndexOf(" "))} ${WITHHELD}`;
}

/** ClickHouse's "Code: 241. DB::Exception", and its Go client's "code: 241, message:". */
const CLICKHOUSE_CODE =
  /^\s*Code: (\d{1,4})\.\s|\bCode: (\d{1,4})\. DB::Exception\b|\bcode: (\d{1,4}), message:/;
const CLICKHOUSE_NAME = /\(([A-Z][A-Z0-9_]+)\)/g;
const PRISMA_CODE = /\b(P(?:10[01]|20[0-3]|30[01])\d)\b/;
const POSTGRES_CODE = new RegExp(
  `\\bSQLSTATE[:= ]{1,3}(${SQLSTATE})\\b|\\bRaw query failed\\. Code: (${SQLSTATE})\\b|\\bDatabase error code: (${SQLSTATE})\\b`,
);

/** What the pattern's groups hold where it first fits; empty when it does not. */
const findGroups = ({ pattern, text }: { pattern: RegExp; text: string }): string[] =>
  (pattern.exec(text)?.slice(1) ?? []).filter((group) => group !== undefined);

const findClickhouseCodes = (text: string): string[] =>
  findGroups({ pattern: CLICKHOUSE_CODE, text });

const findPostgresCodes = (text: string): string[] => findGroups({ pattern: POSTGRES_CODE, text });

/**
 * The database's own code in the text's safe part, as `<engine>_<code>`; empty when it names
 * none. A quoted value shaped like a code is not one.
 */
export function findDatabaseCodes({ text }: { text: string }): string[] {
  const { safe } = safePartOf(text);
  const names = [...safe.matchAll(CLICKHOUSE_NAME)].flatMap(([, name = ""]) =>
    CLICKHOUSE_NAMES.has(name) ? [name] : [],
  );
  const prisma = findGroups({ pattern: PRISMA_CODE, text: safe });
  return [
    ...findClickhouseCodes(safe).map((code) => `clickhouse_${code}`),
    ...new Set(names.map((name) => `clickhouse_${name}`)),
    ...prisma.map((code) => `prisma_${code}`),
    ...findPostgresCodes(safe).map((code) => `postgres_${code}`),
  ];
}
