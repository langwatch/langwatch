/**
 * One LangWatchQL statement and its parse: the text a Query tab edits, what words draw from it,
 * and the describe answer fetched after a short pause. Edits made in words print locally, so the
 * words move at once and the parse confirms them. The caller supplies describe and the printer.
 * @see modules/analytics/specs/lwql-statement-parse.feature
 */
import { useEffect, useState } from "react";

/** A reason the parse refused the statement; matches the design system's StatementIssue. */
export type StatementIssueLike = {
  code: string;
  message: string;
  at?: { line: number; column: number } | undefined;
};

/** Where the statement stands; matches the design system's StatementCheck. */
export type StatementCheckLike =
  | { status: "empty" }
  | { status: "checking" }
  | { status: "valid" }
  | { status: "invalid"; issues: readonly StatementIssueLike[] }
  | { status: "failed" };

export type LwqlStatementAnswer<Parsed> =
  | { valid: true; parsed: Parsed }
  | { valid: false; issues: readonly StatementIssueLike[] };

export type LwqlDescribeResult<Parsed> = {
  data: LwqlStatementAnswer<Parsed> | undefined;
  isFetching: boolean;
  isError: boolean;
  refetch: () => void;
};

/** The pause after the last keystroke before a statement is parsed. */
export const LWQL_DESCRIBE_DEBOUNCE_MS = 250;

/** How a statement reads now. */
export type LwqlStatementReading<Parsed> = {
  statement: string;
  /** This statement's parse when drawn, else the last statement's that parsed. */
  parsed: Parsed;
  /** The last statement's parse the server accepted. */
  accepted: Parsed;
  /** Whether the parse prints back this whole statement, so an edit in words keeps all of it. */
  isEditableInWords: boolean;
  /** Whether `parsed` holds less than its statement says; while checking, the last accepted one. */
  isBeyondWords: boolean;
  check: StatementCheckLike;
  /** Whether describe has accepted this very statement. */
  isConfirmed: boolean;
  retry: () => void;
};

/** A statement the hook holds: how it reads, and the two ways it changes. */
export type LwqlStatementParse<Parsed> = LwqlStatementReading<Parsed> & {
  writeStatement: (statement: string) => void;
  editParsed: (next: { parsed: Parsed; statement: string }) => void;
};

/** The text as a caller holds it, and its parse where an edit in words printed it. */
export type HeldLwqlStatement<Parsed> = Readonly<{
  statement: string;
  print?: Readonly<{ parsed: Parsed }> | undefined;
}>;

type LwqlStatementReader<Parsed> = {
  /** What a saved statement shows before its first parse. */
  undrawn: Parsed;
  /** Called every render with the debounced, trimmed statement; "" means do not fetch. */
  useDescribe: (query: string) => LwqlDescribeResult<Parsed>;
  printsBack: (args: { statement: string; parsed: Parsed }) => boolean;
  debounceMs?: number;
};

type Drawn<Parsed> = { statement: string; parsed: Parsed; printsBack: boolean };

function useDebounced({ value, delayMs }: { value: string; delayMs: number }): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

/**
 * Describe reads the trimmed statement; an issue's place moves past the blank lines and spaces
 * the editor still shows before it.
 */
function inShownText({
  issue,
  statement,
}: {
  issue: StatementIssueLike;
  statement: string;
}): StatementIssueLike {
  if (!issue.at) return issue;
  const lines = (/^\s*/.exec(statement)?.[0] ?? "").split("\n");
  const indent = lines.at(-1)?.length ?? 0;
  const { line, column } = issue.at;
  return {
    ...issue,
    at: { line: line + lines.length - 1, column: line === 1 ? column + indent : column },
  };
}

function deriveCheck<Parsed>({
  statement,
  answer,
  hasFailed,
  isDrawn,
}: {
  statement: string;
  answer: LwqlStatementAnswer<Parsed> | undefined;
  hasFailed: boolean;
  isDrawn: boolean;
}): StatementCheckLike {
  if (statement.trim().length === 0) return { status: "empty" };
  if (answer?.valid) return { status: "valid" };
  if (answer) {
    return {
      status: "invalid",
      issues: answer.issues.map((issue) => inShownText({ issue, statement })),
    };
  }
  if (hasFailed) return { status: "failed" };
  return isDrawn ? { status: "valid" } : { status: "checking" };
}

/** Asked on each render: the caller's printer can start to print a statement it kept. */
function isPrintedNow<Parsed>({
  statement,
  drawn,
  printsBack,
}: {
  statement: string;
  drawn: Drawn<Parsed>;
  printsBack: (args: { statement: string; parsed: Parsed }) => boolean;
}): boolean {
  if (drawn.statement !== statement) return false;
  if (drawn.printsBack) return true;
  return statement !== "" && printsBack({ statement, parsed: drawn.parsed });
}

/** A statement as its print draws it; undefined for one that was typed. */
function printedOf<Parsed>({
  statement,
  print,
}: HeldLwqlStatement<Parsed>): Drawn<Parsed> | undefined {
  return print && { statement, parsed: print.parsed, printsBack: true };
}

/** What the words draw from now: the print the statement came with, else the last thing drawn. */
function drawnNowOf<Parsed>({
  statement,
  printed,
  last,
}: {
  statement: string;
  printed: Drawn<Parsed> | undefined;
  last: Drawn<Parsed>;
}): Drawn<Parsed> {
  if (printed === undefined) return last;
  return last.statement === statement && last.parsed === printed.parsed ? last : printed;
}

/** Whether what is shown holds less than its statement says. */
function isShownBeyondWords<Parsed>({
  statement,
  drawn,
  accepted,
  isPrintedBack,
}: {
  statement: string;
  drawn: Drawn<Parsed>;
  accepted: Drawn<Parsed>;
  isPrintedBack: boolean;
}): boolean {
  if (drawn.statement === statement) return !isPrintedBack;
  return accepted.statement !== "" && !accepted.printsBack;
}

/** The parse of a statement this hook holds. */
export function useLwqlStatementParse<Parsed>({
  initialStatement,
  initial,
  ...reader
}: LwqlStatementReader<Parsed> & {
  /** The saved statement an edit starts from; absent, a new statement drawn from `initial`. */
  initialStatement?: string | undefined;
  initial: { statement: string; parsed: Parsed };
}): LwqlStatementParse<Parsed> {
  const [held, setHeld] = useState<HeldLwqlStatement<Parsed>>(
    initialStatement === undefined
      ? { statement: initial.statement, print: { parsed: initial.parsed } }
      : { statement: initialStatement },
  );
  const reading = useLwqlStatementParseOf({ ...reader, held });
  return {
    ...reading,
    writeStatement: (statement) => setHeld({ statement }),
    editParsed: ({ statement, parsed }) => setHeld({ statement, print: { parsed } }),
  };
}

/** The parse of a statement the caller holds and may change at any time, print included. */
export function useLwqlStatementParseOf<Parsed>({
  held,
  undrawn,
  useDescribe,
  printsBack,
  debounceMs = LWQL_DESCRIBE_DEBOUNCE_MS,
}: LwqlStatementReader<Parsed> & {
  held: HeldLwqlStatement<Parsed>;
}): LwqlStatementReading<Parsed> {
  const { statement } = held;
  const printed = printedOf(held);
  const start = printed ?? { statement: "", parsed: undrawn, printsBack: false };
  const [lastDrawn, setDrawn] = useState<Drawn<Parsed>>(start);
  const [accepted, setAccepted] = useState<Drawn<Parsed>>(start);
  const drawn = drawnNowOf({ statement, printed, last: lastDrawn });
  // Kept past the next keystroke, so typing back to a printed statement shows it at once.
  if (drawn !== lastDrawn) setDrawn(drawn);
  const debounced = useDebounced({ value: statement, delayMs: debounceMs });
  const describe = useDescribe(debounced.trim());

  const isAnswerForStatement =
    debounced === statement && !describe.isFetching && describe.data !== undefined;
  const answer = isAnswerForStatement ? describe.data : undefined;
  if (answer?.valid && (accepted.statement !== statement || drawn.statement !== statement)) {
    const next = {
      statement,
      parsed: answer.parsed,
      printsBack: printsBack({ statement, parsed: answer.parsed }),
    };
    setAccepted(next);
    if (drawn.statement !== statement) setDrawn(next);
  }

  const isDrawn = drawn.statement === statement;
  const isPrintedBack = isPrintedNow({ statement, drawn, printsBack });
  const isAcceptedBeyondWords = accepted.statement === statement && !accepted.printsBack;
  if (isPrintedBack && isAcceptedBeyondWords) setAccepted({ ...accepted, printsBack: true });
  return {
    statement,
    parsed: isDrawn ? drawn.parsed : accepted.parsed,
    accepted: accepted.parsed,
    isEditableInWords: isPrintedBack,
    isBeyondWords: isShownBeyondWords({ statement, drawn, accepted, isPrintedBack }),
    check: deriveCheck({
      statement,
      answer,
      hasFailed: debounced === statement && describe.isError && !describe.isFetching,
      isDrawn,
    }),
    isConfirmed: answer?.valid === true,
    retry: () => describe.refetch(),
  };
}
