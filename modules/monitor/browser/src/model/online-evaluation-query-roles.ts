/**
 * Which lines of a LangWatchQL statement hold what the judge reads (the selections) and which
 * hold the filters (WHERE), so the Query view can tint them.
 */
export type QueryLineRole = "selection" | "filter";

const CLAUSE = /\b(SELECT|FROM|WHERE|GROUP\s+BY|ORDER\s+BY|HAVING|LIMIT)\b/gi;
const QUOTED = /'(?:[^'\\]|\\.)*'?|"(?:[^"\\]|\\.)*"?/g;

function clausesOf(line: string): string[] {
  const bare = line.replace(QUOTED, "''");
  return [...bare.matchAll(CLAUSE)].map((match) => match[1]!.toUpperCase().split(/\s+/)[0]!);
}

/**
 * A line is a filter when it is inside WHERE or opens it, even after SELECT on the same line; it
 * is a selection when it is inside SELECT and holds more than the keyword.
 */
export function queryLineRoles(statement: string): (QueryLineRole | undefined)[] {
  let clause = "";
  return statement.split("\n").map((line) => {
    const opened = clausesOf(line);
    const startsWithClause = /^\s*(SELECT|FROM|WHERE|GROUP|ORDER|HAVING|LIMIT)\b/i.test(line);
    const atStart = startsWithClause ? opened[0]! : clause;
    if (opened.length > 0) clause = opened[opened.length - 1]!;
    if (atStart === "WHERE" || opened.includes("WHERE")) return "filter";
    const isBareSelect = startsWithClause && line.trim().length <= "SELECT".length;
    return atStart === "SELECT" && !isBareSelect ? "selection" : undefined;
  });
}
