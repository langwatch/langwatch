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

/** A command line found inside a substitution, with the ones nested in it. */
export interface Substitution {
  text: string;
  inner: Substitution[];
}

/** How many substitutions may stand inside each other before the line is refused. */
export const SUBSTITUTION_DEPTH_LIMIT = 8;

/**
 * The command lines in each `$(...)`, backquotes, `<(...)` and `>(...)`, nested ones too,
 * also in double quotes and unquoted here-documents; none in single quotes, comments,
 * quoted here-documents or `$((...))`. Past the depth limit the reading stops and says so.
 */
export function readSubstitutions(text: string): { found: Substitution[]; tooDeep: boolean } {
  const reader = new SubstitutionReader();
  const found = reader.scan({ text, from: 0, closing: false }).found;
  return { found, tooDeep: reader.tooDeep };
}

/** The outermost command lines of a line's substitutions, as text. */
export function substitutionBodies(text: string): string[] {
  return readSubstitutions(text).found.map((each) => each.text);
}

interface Scan {
  found: Substitution[];
  end: number;
}

interface Arithmetic {
  end: number | null;
  found: Substitution[];
}

/** One reading of a line: each start is read once, its answer kept for a second look. */
class SubstitutionReader {
  tooDeep = false;
  private depth = 0;
  private readonly scans = new Map<string, Map<number, Scan>>();
  private readonly sums = new Map<string, Map<number, Arithmetic>>();

  /** Reads from `from` to the end, or to the bracket that closes a substitution. */
  scan({ text, from, closing }: { text: string; from: number; closing: boolean }): Scan {
    const kept = closing ? this.scans.get(text)?.get(from) : undefined;
    if (kept !== undefined) return kept;
    const scan = this.scanOnce({ text, from, closing });
    if (closing) keep({ store: this.scans, text, at: from, value: scan });
    return scan;
  }

  private scanOnce({ text, from, closing }: { text: string; from: number; closing: boolean }) {
    const found: Substitution[] = [];
    const heredocs: Heredoc[] = [];
    let quoted = false;
    let depth = 0;
    let cases = 0;
    for (let at = from; at < text.length; at += 1) {
      const char = text[at]!;
      const skipped = this.skippedTo({ text, at, quoted, heredocs, found });
      if (skipped !== null) at = skipped;
      else if (char === '"') quoted = !quoted;
      else if (!closing || quoted) continue;
      else if (wordAt({ text, at, word: "case" })) cases += 1;
      else if (wordAt({ text, at, word: "esac" })) cases = Math.max(0, cases - 1);
      else if (char === "(") depth += 1;
      // In a case branch a closing bracket ends a pattern, not the substitution.
      else if (char === ")" && depth === 0 && cases === 0) return { found, end: at };
      else if (char === ")" && depth > 0) depth -= 1;
    }
    return { found, end: text.length };
  }

  /** Where the scan goes on after a form it steps over at `at`; null when there is none. */
  private skippedTo({
    text,
    at,
    quoted,
    heredocs,
    found,
  }: {
    text: string;
    at: number;
    quoted: boolean;
    heredocs: Heredoc[];
    found: Substitution[];
  }): number | null {
    const char = text[at]!;
    if (char === "\\") return at + 1;
    const arithmetic = this.arithmeticEnd({ text, at, found });
    if (arithmetic !== null) return arithmetic;
    const substitution = this.substitutionAt({ text, at, quoted, found });
    if (substitution !== at) return substitution;
    if (quoted) return null;
    if (char === "'") return closingQuote({ text, from: at + 1, escapes: text[at - 1] === "$" });
    if (char === "#" && (at === 0 || /[\s;&|()]/.test(text[at - 1]!))) return lineEnd(text, at) - 1;
    if (char === "\n" && heredocs.length > 0) {
      return this.heredocText({ text, from: at + 1, heredocs: heredocs.splice(0), found }) - 1;
    }
    if (text.startsWith("<<<", at)) return at + 2;
    const start = char === "<" ? heredocAt({ text, at }) : null;
    if (start === null) return null;
    heredocs.push(start.doc);
    return start.next;
  }

  /** At a substitution's start, what it holds added and the index of its end; else `at`. */
  private substitutionAt({
    text,
    at,
    quoted,
    found,
  }: {
    text: string;
    at: number;
    quoted: boolean;
    found: Substitution[];
  }): number {
    const backquoted = text[at] === "`";
    if (!backquoted && !opensSubstitution({ text, at, quoted })) return at;
    if (!this.enter()) return text.length;
    try {
      if (!backquoted) {
        const scan = this.scan({ text, from: at + 2, closing: true });
        found.push({ text: text.slice(at + 2, scan.end), inner: scan.found });
        return scan.end;
      }
      const end = closingBackquote({ text, from: at + 1 });
      // Inside backquotes a backslash before a backquote, `$` or backslash is taken away first.
      const body = text.slice(at + 1, end).replace(/\\([`$\\])/g, "$1");
      found.push({ text: body, inner: this.scan({ text: body, from: 0, closing: false }).found });
      return end;
    } finally {
      this.depth -= 1;
    }
  }

  /** One level deeper; false, and the line too deep, past the limit. */
  private enter(): boolean {
    if (this.depth >= SUBSTITUTION_DEPTH_LIMIT) {
      this.tooDeep = true;
      return false;
    }
    this.depth += 1;
    return true;
  }

  /** The here-documents' text from `from`, the unquoted ones read for substitutions; their end. */
  private heredocText({
    text,
    from,
    heredocs,
    found,
  }: {
    text: string;
    from: number;
    heredocs: Heredoc[];
    found: Substitution[];
  }): number {
    let at = from;
    for (const heredoc of heredocs) {
      while (at < text.length) {
        const end = lineEnd(text, at);
        const line = text.slice(at, end);
        at = end + 1;
        const written = heredoc.tabs ? line.replace(/^\t+/, "") : line;
        if (written === heredoc.end) break;
        if (!heredoc.quoted) found.push(...this.lineSubstitutions(line));
      }
    }
    return Math.min(at, text.length);
  }

  /** The substitutions of a here-document line, where quotes are text and backslashes escape. */
  private lineSubstitutions(line: string): Substitution[] {
    const found: Substitution[] = [];
    for (let at = 0; at < line.length; at += 1) {
      if (line[at] === "\\") at += 1;
      else at = this.substitutionAt({ text: line, at, quoted: true, found });
    }
    return found;
  }

  /**
   * Where `$((...))` ends when it is arithmetic: its inner brackets closed and `))` last,
   * the substitutions in it added. Null when it is none, so it is read as a substitution.
   */
  private arithmeticEnd({ text, at, found }: { text: string; at: number; found: Substitution[] }) {
    if (!text.startsWith("$((", at)) return null;
    const sum = this.sums.get(text)?.get(at) ?? this.arithmeticOnce({ text, at });
    keep({ store: this.sums, text, at, value: sum });
    if (sum.end !== null) found.push(...sum.found);
    return sum.end;
  }

  private arithmeticOnce({ text, at }: { text: string; at: number }): Arithmetic {
    const found: Substitution[] = [];
    if (!this.enter()) return { end: text.length, found };
    try {
      let depth = 0;
      for (let index = at + 3; index < text.length; index += 1) {
        const char = text[index]!;
        const substitution = this.substitutionAt({ text, at: index, quoted: true, found });
        if (substitution !== index) index = substitution;
        else if (char === "(") depth += 1;
        else if (char === ")" && depth > 0) depth -= 1;
        else if (char === ")") return { end: text[index + 1] === ")" ? index + 1 : null, found };
      }
      return { end: null, found };
    } finally {
      this.depth -= 1;
    }
  }
}

/** Keeps a reading's answer for its text and start. */
function keep<T>({
  store,
  text,
  at,
  value,
}: {
  store: Map<string, Map<number, T>>;
  text: string;
  at: number;
  value: T;
}): void {
  const kept = store.get(text) ?? new Map<number, T>();
  kept.set(at, value);
  store.set(text, kept);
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

/** True at a `$(`, or at a `<(` or `>(` outside double quotes; arithmetic is read before. */
function opensSubstitution({ text, at, quoted }: { text: string; at: number; quoted: boolean }) {
  if (text[at + 1] !== "(") return false;
  if (text[at] === "$") return true;
  return !quoted && (text[at] === "<" || text[at] === ">");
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
