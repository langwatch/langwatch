/**
 * Finds the command lines inside a shell line's substitutions, reading quotes,
 * comments, arithmetic and here-documents as the shell does, so text the shell
 * never runs is never taken for a command line.
 */

interface Heredoc {
  end: string;
  quoted: boolean;
  /** `<<-`: tabs before the end word are dropped. */
  tabs: boolean;
}

/**
 * A here-document that starts at `at`, its end word read from all its pieces as the shell
 * joins them, quoted when any piece is; and where its operator ends. Null for none.
 */
function heredocAt({
  text,
  at,
}: {
  text: string;
  at: number;
}): { doc: Heredoc; next: number } | null {
  if (!text.startsWith("<<", at) || text[at + 2] === "<") return null;
  const tabs = text[at + 2] === "-";
  let next = at + (tabs ? 3 : 2);
  while (text[next] === " " || text[next] === "\t") next += 1;
  let end = "";
  let quoted = false;
  while (next < text.length && !/[\s;&|<>()]/.test(text[next]!)) {
    const piece = endWordPiece({ text, at: next });
    end += piece.text;
    quoted ||= piece.quoted;
    next = piece.next;
  }
  return end === "" ? null : { doc: { end, quoted, tabs }, next: next - 1 };
}

interface Scan {
  bodies: string[];
  end: number;
}

/**
 * The text inside each outermost `$(...)`, backquotes, `<(...)` and `>(...)` of a line,
 * also inside double quotes and an unquoted here-document; none inside single quotes,
 * a comment, a quoted here-document or `$((...))`.
 */
export function substitutionBodies(text: string): string[] {
  return scanLine({ text, from: 0, closing: false }).bodies;
}

/** Reads from `from` to the end, or to the bracket that closes a substitution when `closing`. */
function scanLine({ text, from, closing }: { text: string; from: number; closing: boolean }): Scan {
  const bodies: string[] = [];
  const heredocs: Heredoc[] = [];
  let quoted = false;
  let depth = 0;
  let cases = 0;
  for (let at = from; at < text.length; at += 1) {
    const char = text[at]!;
    const skipped = skippedTo({ text, at, quoted, heredocs, bodies });
    if (skipped !== null) at = skipped;
    else if (char === '"') quoted = !quoted;
    else if (!closing || quoted) continue;
    else if (wordAt({ text, at, word: "case" })) cases += 1;
    else if (wordAt({ text, at, word: "esac" })) cases = Math.max(0, cases - 1);
    else if (char === "(") depth += 1;
    // In a case branch a closing bracket ends a pattern, not the substitution.
    else if (char === ")" && depth === 0 && cases === 0) return { bodies, end: at };
    else if (char === ")" && depth > 0) depth -= 1;
  }
  return { bodies, end: text.length };
}

/** Where the scan goes on after a form it steps over at `at`; null when there is none. */
function skippedTo({
  text,
  at,
  quoted,
  heredocs,
  bodies,
}: {
  text: string;
  at: number;
  quoted: boolean;
  heredocs: Heredoc[];
  bodies: string[];
}): number | null {
  const char = text[at]!;
  if (char === "\\") return at + 1;
  const arithmetic = arithmeticEnd({ text, at, bodies });
  if (arithmetic !== null) return arithmetic;
  const substitution = substitutionAt({ text, at, quoted, bodies });
  if (substitution !== at) return substitution;
  if (quoted) return null;
  if (char === "'") return closingQuote({ text, from: at + 1, escapes: text[at - 1] === "$" });
  if (char === "#" && (at === 0 || /[\s;&|()]/.test(text[at - 1]!))) return lineEnd(text, at) - 1;
  if (char === "\n" && heredocs.length > 0) {
    return heredocText({ text, from: at + 1, heredocs: heredocs.splice(0), bodies }) - 1;
  }
  if (text.startsWith("<<<", at)) return at + 2;
  const start = char === "<" ? heredocAt({ text, at }) : null;
  if (start === null) return null;
  heredocs.push(start.doc);
  return start.next;
}

/** One piece of a here-document's end word: a quoted text, an escaped sign or a plain one. */
function endWordPiece({ text, at }: { text: string; at: number }) {
  const char = text[at]!;
  if (char === "'" || char === '"') {
    const close = text.indexOf(char, at + 1);
    const stop = close === -1 ? text.length : close;
    return { text: text.slice(at + 1, stop), quoted: true, next: stop + 1 };
  }
  if (char === "\\") return { text: text[at + 1] ?? "", quoted: true, next: at + 2 };
  return { text: char, quoted: false, next: at + 1 };
}

/** True when the shell word `word` stands at `at`, alone. */
const wordAt = ({ text, at, word }: { text: string; at: number; word: string }): boolean =>
  text.startsWith(word, at) &&
  (at === 0 || /[\s;&|(]/.test(text[at - 1]!)) &&
  !/[^\s;&|)]/.test(text[at + word.length] ?? " ");

/** At a substitution's start, its body added and the index of its end; else the same index. */
function substitutionAt({
  text,
  at,
  quoted,
  bodies,
}: {
  text: string;
  at: number;
  quoted: boolean;
  bodies: string[];
}): number {
  if (text[at] === "`") {
    const end = closingBackquote({ text, from: at + 1 });
    // Inside backquotes a backslash before a backquote, `$` or backslash is taken away first.
    bodies.push(text.slice(at + 1, end).replace(/\\([`$\\])/g, "$1"));
    return end;
  }
  if (!opensSubstitution({ text, at, quoted })) return at;
  const { end } = scanLine({ text, from: at + 2, closing: true });
  bodies.push(text.slice(at + 2, end));
  return end;
}

/** True at a `$(`, or at a `<(` or `>(` outside double quotes; arithmetic is read before. */
function opensSubstitution({ text, at, quoted }: { text: string; at: number; quoted: boolean }) {
  if (text[at + 1] !== "(") return false;
  if (text[at] === "$") return true;
  return !quoted && (text[at] === "<" || text[at] === ">");
}

/** The here-documents' text from `from`, the unquoted ones read for substitutions; their end. */
function heredocText({
  text,
  from,
  heredocs,
  bodies,
}: {
  text: string;
  from: number;
  heredocs: Heredoc[];
  bodies: string[];
}): number {
  let at = from;
  for (const heredoc of heredocs) {
    while (at < text.length) {
      const end = lineEnd(text, at);
      const line = text.slice(at, end);
      at = end + 1;
      const written = heredoc.tabs ? line.replace(/^\t+/, "") : line;
      if (written === heredoc.end) break;
      if (!heredoc.quoted) bodies.push(...lineSubstitutions(line));
    }
  }
  return Math.min(at, text.length);
}

/** The substitutions of a here-document line, where quotes are text and backslashes escape. */
function lineSubstitutions(line: string): string[] {
  const bodies: string[] = [];
  for (let at = 0; at < line.length; at += 1) {
    if (line[at] === "\\") at += 1;
    else at = substitutionAt({ text: line, at, quoted: true, bodies });
  }
  return bodies;
}

/** Where the line that holds `at` ends: its newline, or the end of the text. */
const lineEnd = (text: string, at: number): number => {
  const end = text.indexOf("\n", at);
  return end === -1 ? text.length : end;
};

/** Where a single-quoted text ends; in `$'...'` a backslash keeps the next sign. */
function closingQuote({ text, from, escapes }: { text: string; from: number; escapes: boolean }) {
  for (let at = from; at < text.length; at += 1) {
    if (escapes && text[at] === "\\") at += 1;
    else if (text[at] === "'") return at;
  }
  return text.length;
}

/** Where a backquoted text ends: its closing backquote not escaped, or the end of the line. */
function closingBackquote({ text, from }: { text: string; from: number }): number {
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === "\\") at += 1;
    else if (text[at] === "`") return at;
  }
  return text.length;
}

/**
 * Where `$((...))` ends when it is arithmetic: its inner brackets closed and `))` last,
 * the substitutions in it added. Null when it is none, so it is read as a substitution.
 */
function arithmeticEnd({ text, at, bodies }: { text: string; at: number; bodies: string[] }) {
  if (!text.startsWith("$((", at)) return null;
  const inside: string[] = [];
  let depth = 0;
  for (let index = at + 3; index < text.length; index += 1) {
    const char = text[index]!;
    const substitution = substitutionAt({ text, at: index, quoted: true, bodies: inside });
    if (substitution !== index) index = substitution;
    else if (char === "(") depth += 1;
    else if (char === ")" && depth > 0) depth -= 1;
    else if (char === ")") {
      if (text[index + 1] !== ")") return null;
      bodies.push(...inside);
      return index + 1;
    }
  }
  return null;
}
