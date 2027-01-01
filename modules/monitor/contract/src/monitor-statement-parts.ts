/**
 * The comments and quoted parts of a query statement, read in one pass, so a statement of any
 * length and shape is read in time that grows with its length. Pure.
 * @see modules/monitor/specs/online-evaluation-long-statements.feature
 */

/** A comment, a string literal or a quoted identifier, and where its first character is. */
type StatementPart = Readonly<{ text: string; at: number }>;

type StatementReading = Readonly<{
  statement: string;
  /** Whether `#` opens a comment to the end of its line, as ClickHouse reads it. */
  readsHashComments: boolean;
}>;

/** Where a comment to the end of its line ends, before the line break. */
function lineEndOf({ statement, at }: { statement: string; at: number }) {
  const end = statement.indexOf("\n", at);
  return { isClosed: true, end: end === -1 ? statement.length : end };
}

/** A backslash that escapes nothing: before a line break, or last in the statement. */
const ESCAPES_NOTHING = /^[\n\r\u2028\u2029]?$/;

/**
 * Where the quoted part opened at `at` ends, a doubled quote inside it kept as text. For one
 * that never closes, how far it was read: every quote up to there is escaped and opens none.
 */
function quotedEndOf({ statement, at }: { statement: string; at: number }) {
  const quote = statement.charAt(at);
  let lastDoubled = -1;
  let index = at + 1;
  while (index < statement.length) {
    const char = statement.charAt(index);
    const next = statement.charAt(index + 1);
    if (char === quote && next !== quote) return { isClosed: true, end: index + 1 };
    if (char === quote) lastDoubled = index;
    const isEscape = char === "\\" && quote === "'";
    if (isEscape && ESCAPES_NOTHING.test(next)) break;
    index += char === quote || isEscape ? 2 : 1;
  }
  return lastDoubled === -1
    ? { isClosed: false, end: index }
    : { isClosed: true, end: lastDoubled + 1 };
}

/** Where a comment between its marks ends; one that never closes reaches the statement's end. */
function blockEndOf({ statement, at }: { statement: string; at: number }) {
  const close = statement.indexOf("*/", at + 2);
  return close === -1
    ? { isClosed: false, end: statement.length }
    : { isClosed: true, end: close + 2 };
}

/** Reads the part an opener starts: whether it closes, and where it ends. */
function readPart({ opener, ...from }: { statement: string; opener: string; at: number }) {
  if (opener === "--" || opener === "#") return lineEndOf(from);
  return opener === "/*" ? blockEndOf(from) : quotedEndOf(from);
}

/** The statement's comments and quoted parts in order. One that never closes is plain text. */
export function statementPartsOf({
  statement,
  readsHashComments,
}: StatementReading): StatementPart[] {
  const opens = readsHashComments ? /--|#|\/\*|['"`]/g : /--|\/\*|['"`]/g;
  /** Up to where an opener is known to open nothing, so no stretch is read again for it. */
  const plainUntil = new Map<string, number>();
  const parts: StatementPart[] = [];
  for (let open = opens.exec(statement); open !== null; open = opens.exec(statement)) {
    const [opener] = open;
    const at = open.index;
    if (at < (plainUntil.get(opener) ?? 0)) continue;
    const { isClosed, end } = readPart({ statement, opener, at });
    if (isClosed) parts.push({ text: statement.slice(at, end), at });
    else plainUntil.set(opener, end);
    opens.lastIndex = isClosed ? end : at + 1;
  }
  return parts;
}

/** The statement with each of its comments and quoted parts rewritten. */
export function withPartsRewritten({
  rewrite,
  ...reading
}: StatementReading & { rewrite: (part: string) => string }): string {
  const { statement } = reading;
  let written = "";
  let from = 0;
  for (const { text, at } of statementPartsOf(reading)) {
    written += statement.slice(from, at) + rewrite(text);
    from = at + text.length;
  }
  return written + statement.slice(from);
}

/** Comments and literals drop; a quoted identifier keeps its name, with no brackets in it. */
export function unquotedStatementOf(reading: StatementReading): string {
  return withPartsRewritten({
    ...reading,
    rewrite: (part) => (/^["`]/.test(part) ? ` ${part.slice(1, -1).replace(/\W/g, "_")} ` : " "),
  });
}
