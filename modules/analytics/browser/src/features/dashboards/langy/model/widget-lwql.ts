/** A widget's LangWatchQL as its Langy context carries it: without comments, cut to fit. Pure. */

/** Index just past the literal that opens at `start`; a backslash or a doubled quote escapes. */
function literalEnd({ sql, start }: { sql: string; start: number }): number {
  const quote = sql[start];
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === "\\") i += 2;
    else if (sql[i] !== quote) i += 1;
    else if (sql[i + 1] === quote) i += 2;
    else return i + 1;
  }
  return sql.length;
}

/**
 * Drops `--` and block comments outside literals. The ref is collapsed to one line on the
 * server, so a line comment left in would swallow the query after it.
 */
export function stripLwqlComments(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const [ch, next] = [sql[i], sql[i + 1]];
    if (ch === "'" || ch === '"' || ch === "`") {
      const end = literalEnd({ sql, start: i });
      out += sql.slice(i, end);
      i = end;
    } else if (ch === "-" && next === "-") {
      const newline = sql.indexOf("\n", i);
      i = newline === -1 ? sql.length : newline;
      out += " ";
    } else if (ch === "/" && next === "*") {
      const close = sql.indexOf("*/", i + 2);
      i = close === -1 ? sql.length : close + 2;
      out += " ";
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

function truncated({ sql, room }: { sql: string; room: number }): string {
  if (sql.length <= room) return sql;
  const marker = (cut: number) => ` -- [truncated: ${cut} more characters]`;
  const kept = Math.max(room - marker(sql.length).length, 0);
  return `${sql.slice(0, kept)}${marker(sql.length - kept)}`;
}

/** Each query's SQL within `room` in all: short ones whole, the rest share what is left. */
export function fittedSql({ sqls, room }: { sqls: readonly string[]; room: number }): string[] {
  const byLength = sqls
    .map((sql, index) => ({ sql, index }))
    .toSorted((a, b) => a.sql.length - b.sql.length);
  const fitted: string[] = [];
  let left = room;
  for (const [position, { sql, index }] of byLength.entries()) {
    const share = Math.floor(left / (byLength.length - position));
    fitted[index] = truncated({ sql, room: share });
    left -= Math.min(sql.length, share);
  }
  return fitted;
}
