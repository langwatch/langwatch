/**
 * The plain grammar a command must fit to run without a card (ADR-129): text
 * bash cannot read in two ways. Anything outside it asks, so a doubt about
 * where a word, a line or a here-document ends never runs. One linear pass.
 */

/**
 * Characters a bare word may hold, letters outside ASCII included. `~`, `[` and
 * `]` are allowed only inside a word (`HEAD~1`, `app/[id]/page.tsx`).
 */
const BARE = /[\p{L}\p{N}_./,:=+@%^*?-]/u;
const INSIDE_ONLY = /[[\]~]/;

/** Characters a double-quoted string may not hold: bash reads each of them. */
const DOUBLE_QUOTED_SPECIAL = /[\\$`'"]/;

/** Characters a single-quoted string may not hold. A backslash stays as written there. */
const SINGLE_QUOTED_SPECIAL = /[$`']/;

/** A here-document delimiter: plain letters, digits and `_`, always quoted. */
const DELIMITER = /^[A-Za-z0-9_]+$/;

/**
 * An output copy (`2>&1`, `>&2`) at `index`: its width, and whether it ends at a
 * blank, a separator or the end, as bash ends it. The one reader of `>&` both
 * this grammar and the policy's parse use, so they cannot split it differently.
 */
export function outputCopyAt(
  text: string,
  index: number,
): { width: number; clean: boolean } | null {
  const match = /^[0-9]?>&[0-9]+/.exec(text.slice(index, index + 12));
  if (match === null) return null;
  const after = text[index + match[0].length];
  return { width: match[0].length, clean: after === undefined || /[ \t\n;&|<>]/.test(after) };
}

/** The redirects the grammar knows, longest first; each takes a target word. */
const REDIRECTS: readonly { text: string; target: boolean }[] = [
  { text: "2>>", target: true },
  { text: "2>", target: true },
  { text: ">>", target: true },
  { text: ">", target: true },
  { text: "<", target: true },
];

const SEPARATORS = ["&&", "||", ";", "|", "\n"];

interface Heredoc {
  delimiter: string;
  stripTabs: boolean;
}

/** One pass over a command; `fits` is false as soon as the text leaves the grammar. */
class PlainReader {
  private index = 0;
  private wordOpen = false;
  private expectTarget = false;
  private readonly heredocs: Heredoc[] = [];

  constructor(private readonly text: string) {}

  fits(): boolean {
    while (this.index < this.text.length) {
      if (!this.step()) return false;
    }
    this.closeWord();
    return !this.expectTarget && this.heredocs.length === 0;
  }

  private step(): boolean {
    const char = this.text[this.index]!;
    if (char === " " || char === "\t") return this.endWord(1);
    if (char === "\\") return this.readContinuation();
    if (char === "'") return this.readQuoted({ close: "'", special: SINGLE_QUOTED_SPECIAL });
    if (char === '"') return this.readQuoted({ close: '"', special: DOUBLE_QUOTED_SPECIAL });
    if (!this.wordOpen && this.text.startsWith("<<", this.index)) return this.readHeredocOpener();
    if (!this.wordOpen) {
      const redirect = this.redirectAt();
      if (redirect !== null) return redirect;
    }
    const separator = SEPARATORS.find((entry) => this.text.startsWith(entry, this.index));
    if (separator !== undefined) return this.readSeparator(separator);
    return this.readBare(char);
  }

  /** A word that closes is the target a redirect waited for, if one did. */
  private closeWord(): void {
    if (this.wordOpen) this.expectTarget = false;
    this.wordOpen = false;
  }

  private endWord(width: number): boolean {
    this.closeWord();
    this.index += width;
    return true;
  }

  /** A backslash-newline after a blank only continues the line; any other backslash leaves. */
  private readContinuation(): boolean {
    const before = this.text[this.index - 1];
    if (this.text[this.index + 1] !== "\n" || (before !== " " && before !== "\t")) return false;
    this.index += 2;
    return true;
  }

  private readQuoted({ close, special }: { close: string; special: RegExp }): boolean {
    const end = this.text.indexOf(close, this.index + 1);
    if (end === -1 || special.test(this.text.slice(this.index + 1, end))) return false;
    this.wordOpen = true;
    this.index = end + 1;
    return true;
  }

  /** `@{1}` or `@{upstream}`: no comma and no `..`, so bash keeps it as written. */
  private readReflogBraces(): boolean {
    const match = /^@\{[A-Za-z0-9_-]+\}/.exec(this.text.slice(this.index, this.index + 40));
    if (match === null) return false;
    this.wordOpen = true;
    this.index += match[0].length;
    return true;
  }

  private readBare(char: string): boolean {
    if (char === "@" && this.text[this.index + 1] === "{") return this.readReflogBraces();
    const inside =
      INSIDE_ONLY.test(char) && this.wordOpen && !/[=:]/.test(this.text[this.index - 1]!);
    if (!BARE.test(char) && !inside) return false;
    this.wordOpen = true;
    this.index += 1;
    return true;
  }

  private redirectAt(): boolean | null {
    const copy = outputCopyAt(this.text, this.index);
    if (copy !== null) {
      this.index += copy.width;
      return !this.expectTarget && copy.clean;
    }
    const redirect = REDIRECTS.find((entry) => this.text.startsWith(entry.text, this.index));
    if (redirect === undefined) return null;
    if (this.expectTarget) return false;
    this.expectTarget = redirect.target;
    this.index += redirect.text.length;
    return true;
  }

  private readSeparator(separator: string): boolean {
    this.closeWord();
    if (this.expectTarget) return false;
    // `;;` is not in the grammar; a lone `&`, `|&` included, is no character it reads.
    const next = this.text[this.index + separator.length];
    if (separator === ";" && next === ";") return false;
    this.index += separator.length;
    if (separator === "\n" && this.heredocs.length > 0) return this.readHeredocBodies();
    return true;
  }

  /** `<<'EOF'` or `<<-"EOF"`: a quoted plain delimiter, then a blank, separator or redirect. */
  private readHeredocOpener(): boolean {
    let cursor = this.index + 2;
    const stripTabs = this.text[cursor] === "-";
    if (stripTabs) cursor += 1;
    while (this.text[cursor] === " " || this.text[cursor] === "\t") cursor += 1;
    const quote = this.text[cursor];
    if (quote !== "'" && quote !== '"') return false;
    const end = this.text.indexOf(quote, cursor + 1);
    const delimiter = end === -1 ? "" : this.text.slice(cursor + 1, end);
    if (!DELIMITER.test(delimiter)) return false;
    const after = this.text[end + 1];
    if (after !== undefined && !/[ \t\n;&|<>]/.test(after)) return false;
    this.heredocs.push({ delimiter, stripTabs });
    this.index = end + 1;
    return true;
  }

  /** The bodies follow the line, in order; each ends at a line that is exactly its delimiter. */
  private readHeredocBodies(): boolean {
    for (const { delimiter, stripTabs } of this.heredocs) {
      let found = false;
      while (this.index < this.text.length && !found) {
        const newline = this.text.indexOf("\n", this.index);
        const lineEnd = newline === -1 ? this.text.length : newline;
        const line = this.text.slice(this.index, lineEnd);
        found = (stripTabs ? line.replace(/^\t+/, "") : line) === delimiter;
        this.index = newline === -1 ? this.text.length : lineEnd + 1;
      }
      if (!found) return false;
    }
    this.heredocs.length = 0;
    return true;
  }
}

/** True when the whole command fits the plain grammar. */
export function isPlainCommand(command: string): boolean {
  return new PlainReader(command).fits();
}
