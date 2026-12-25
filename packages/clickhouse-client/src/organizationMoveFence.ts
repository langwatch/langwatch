/** Every database a move writes through starts so: alerts and clean-up recognise it by name. */
export const MOVE_DATABASE_PREFIX = "langwatch_move_";

/** The database one opening of one move writes through; a number is never used twice. */
export function moveDatabaseOf({ label, number }: { label: string; number: number }): string {
  return `${MOVE_DATABASE_PREFIX}${label.replaceAll(/\W/g, "_")}_${number}`;
}

/** UNKNOWN_TABLE, UNKNOWN_DATABASE, TABLE_IS_DROPPED: how a server refuses a dropped database. */
const DROPPED_CODES: ReadonlySet<unknown> = new Set(["60", "81", "218", 60, 81, 218]);

/**
 * The server refused a write because the move's database is gone. Nothing of it was stored: the
 * drop waits for an insert that already runs, and a buffered one is refused at its flush.
 */
export function isMoveFenceRefusal({
  error,
  database,
}: {
  error: unknown;
  database: string;
}): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  return DROPPED_CODES.has(error.code) && error.message.includes(database);
}

const QUALIFIED_NAME = /\b(?:INTO|TABLE|UPDATE|FROM|JOIN)\s+(`?)(\w+)\1\s*\.\s*`?\w/gi;
const QUALIFIED_TABLE = /^`?\w+`?\.`?\w+`?$/;

/** Whether a write names a table with its database, which would go around the move's own. */
export function namesDatabase({ text }: { text: string }): boolean {
  if (QUALIFIED_TABLE.test(text.trim())) return true;
  return [...text.matchAll(QUALIFIED_NAME)].some(([, , name]) => name?.toLowerCase() !== "system");
}
