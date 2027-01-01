/** Every database and role a move writes through starts so: alerts and clean-up know it by name. */
export const MOVE_NAME_PREFIX = "langwatch_move_";

/**
 * What one opening of one move writes through: a database of aliases on a self-run server, a role
 * with the write rights on a managed one, which has no alias tables. A number is never used twice.
 */
export function moveNameOf({ label, number }: { label: string; number: number }): string {
  return `${MOVE_NAME_PREFIX}${label.replaceAll(/\W/g, "_")}_${number}`;
}

/** Whether a database or a role is a way of this label's moves, and not of a longer label's. */
export function isMoveNameOf({ label, name }: { label: string; name: string }): boolean {
  const own = moveNameOf({ label, number: 0 }).slice(0, -1);
  return name.startsWith(own) && /^\d+(_return)?$/.test(name.slice(own.length));
}

/** UNKNOWN_TABLE, UNKNOWN_DATABASE, TABLE_IS_DROPPED, UNKNOWN_ROLE, SET_NON_GRANTED_ROLE. */
const DROPPED_CODES: ReadonlySet<string> = new Set(["60", "81", "218", "511", "512"]);
const ACCESS_DENIED = "497";

function codeOf(error: unknown): string | undefined {
  return error instanceof Error && "code" in error ? String(error.code) : undefined;
}

/**
 * The server refused a write because the database or the role of its move is gone. Nothing of it
 * was stored: the driver waits for an insert that already runs, and a buffered one is refused.
 */
export function isMoveFenceRefusal({ error, name }: { error: unknown; name: string }): boolean {
  const code = codeOf(error);
  return code !== undefined && DROPPED_CODES.has(code) && String(error).includes(name);
}

/**
 * The server refused the user the right to write. A managed server says so for a move's role taken
 * from under a buffered insert, and for a write that names no role; a wrong grant says the same,
 * so only a newer record of the move makes it a wait.
 */
export function isWriteDenied({ error }: { error: unknown }): boolean {
  return codeOf(error) === ACCESS_DENIED;
}

const QUALIFIED_NAME = /\b(?:INTO|TABLE|UPDATE|FROM|JOIN)\s+([`"]?)(\w+)\1\s*\.\s*[`"]?\w/gi;
const QUALIFIED_TABLE = /^[`"]?\w+[`"]?\s*\.\s*[`"]?\w+[`"]?$/;

/** Whether a write names a table with its database, which would go around the move's own. */
export function namesDatabase({ text }: { text: string }): boolean {
  if (QUALIFIED_TABLE.test(text.trim())) return true;
  return [...text.matchAll(QUALIFIED_NAME)].some(([, , name]) => name?.toLowerCase() !== "system");
}
