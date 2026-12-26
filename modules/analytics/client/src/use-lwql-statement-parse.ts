/**
 * One LangWatchQL statement and its parse: the text a Query tab edits, what words draw from it,
 * and the describe answer fetched after a short pause. Edits made in words print locally, so the
 * words move at once and the parse confirms them. The caller supplies describe and the printer.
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

export type LwqlStatementParse<Parsed> = {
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
  writeStatement: (statement: string) => void;
  editParsed: (next: { parsed: Parsed; statement: string }) => void;
  retry: () => void;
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

export function useLwqlStatementParse<Parsed>({
  initialStatement,
  initial,
  undrawn,
  useDescribe,
  printsBack,
  debounceMs = LWQL_DESCRIBE_DEBOUNCE_MS,
}: {
  /** The saved statement an edit starts from; absent, a new statement drawn from `initial`. */
  initialStatement?: string | undefined;
  initial: { statement: string; parsed: Parsed };
  /** What a saved statement shows before its first parse. */
  undrawn: Parsed;
  /** Called every render with the debounced, trimmed statement; "" means do not fetch. */
  useDescribe: (query: string) => LwqlDescribeResult<Parsed>;
  printsBack: (args: { statement: string; parsed: Parsed }) => boolean;
  debounceMs?: number;
}): LwqlStatementParse<Parsed> {
  const isNew = initialStatement === undefined;
  const start: Drawn<Parsed> = isNew
    ? { statement: initial.statement, parsed: initial.parsed, printsBack: true }
    : { statement: "", parsed: undrawn, printsBack: false };
  const [statement, setStatement] = useState(initialStatement ?? initial.statement);
  const [drawn, setDrawn] = useState<Drawn<Parsed>>(start);
  const [accepted, setAccepted] = useState<Drawn<Parsed>>(start);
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
    isBeyondWords: isDrawn ? !isPrintedBack : accepted.statement !== "" && !accepted.printsBack,
    check: deriveCheck({
      statement,
      answer,
      hasFailed: debounced === statement && describe.isError && !describe.isFetching,
      isDrawn,
    }),
    isConfirmed: answer?.valid === true,
    writeStatement: setStatement,
    editParsed: ({ parsed, statement: printed }) => {
      setStatement(printed);
      setDrawn({ statement: printed, parsed, printsBack: true });
    },
    retry: () => describe.refetch(),
  };
}
