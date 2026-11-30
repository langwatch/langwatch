import { HandledError, QueryMemoryExceededError } from "@langwatch/handled-error";

/** ClickHouse's MEMORY_LIMIT_EXCEEDED, by number and by name. */
const MEMORY_LIMIT_EXCEEDED = { code: "241", name: "MEMORY_LIMIT_EXCEEDED" } as const;

/** How many wrappers (`cause`, a handled error's `reasons`) deep the refusal is still found. */
const WRAPPER_DEPTH = 4;

/**
 * Whether ClickHouse aborted the statement at its memory limit: the driver's `code` or `type`,
 * or the anchored `Code: 241.` prefix of raw HTTP text, on the error or a wrapper's cause. The
 * message is never searched for the name: it echoes the query, which a caller writes.
 */
export function isClickHouseMemoryLimitError(error: unknown): boolean {
  return raisedMemoryLimit({ error, depth: 0 });
}

function raisedMemoryLimit({ error, depth }: { error: unknown; depth: number }): boolean {
  if (!(error instanceof Error) || depth > WRAPPER_DEPTH) return false;
  const { code, type } = error as { code?: unknown; type?: unknown };
  if (code === "query_memory_exceeded" || String(code) === MEMORY_LIMIT_EXCEEDED.code) return true;
  if (type === MEMORY_LIMIT_EXCEEDED.name || /^Code:\s*241\b/.test(error.message)) return true;
  const wrapped = [error.cause, ...(HandledError.isHandled(error) ? (error.reasons ?? []) : [])];
  return wrapped.some((inner) => raisedMemoryLimit({ error: inner, depth: depth + 1 }));
}

/**
 * The typed 422 a read answers for a memory refusal (`query_memory_exceeded`, the raw error in
 * `reasons`), or `undefined` for any other failure. `hint` names the caller's own remedy.
 */
export function clickHouseMemoryLimitRefusal({
  error,
  hint,
}: {
  error: unknown;
  hint?: string;
}): QueryMemoryExceededError | undefined {
  if (!isClickHouseMemoryLimitError(error)) return undefined;
  if (error instanceof QueryMemoryExceededError && hint === undefined) return error;
  return new QueryMemoryExceededError({
    reasons: [error as Error],
    ...(hint === undefined ? {} : { hint }),
  });
}
