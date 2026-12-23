/**
 * Reads the regular expressions of `pii.readAround` for the linear matcher: JavaScript's syntax,
 * `^` and `$` at each line, plus `(?i)`, `(?m)`, `(?s)` and `(?i:…)`.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */

/** What may stand at one place: a character, a class or an escape, as JavaScript writes it. */
export type PatternAtom = Readonly<{ source: string; ignoreCase: boolean }>;

export type AssertionType = "line_start" | "line_end" | "word_edge" | "no_word_edge";

export type PatternNode =
  | Readonly<{ kind: "atom"; atom: PatternAtom }>
  | Readonly<{ kind: "sequence" | "either"; items: readonly PatternNode[] }>
  | Readonly<{ kind: "assertion"; type: AssertionType; ignoreCase: boolean }>
  | Readonly<{ kind: "repeat"; item: PatternNode; least: number; most: number; isLazy: boolean }>;

/** A pattern that cannot be run, with a sentence for the person who wrote it. */
export class LinearPatternError extends Error {
  override readonly name = "LinearPatternError";
}

/** As RE2 has it: a counted repeat is written out, so its count is bounded. */
const MAX_COUNT = 1_000;
const MAX_NESTING = 50;

const ESCAPE =
  /^\\(?:[pP]\{[\w=]{1,40}\}|u[\da-fA-F]{4}|x[\da-fA-F]{2}|c[a-zA-Z]|[dDsSwWtnrfv]|0(?!\d)|[^\w\s])/;
/** Half of a character that takes two code units, as itself or as an escape. */
const HALF_CHARACTER = /[\uD800-\uDFFF]|(?<!\\)(?:\\\\)*\\u[dD][89a-fA-F]/;
const ASSERTION_ESCAPES: ReadonlyMap<string, AssertionType> = new Map([
  ["b", "word_edge"],
  ["B", "no_word_edge"],
]);

class SyntaxReader {
  readonly #source: string;
  #at = 0;
  #nesting = 0;
  #ignoreCase: boolean;
  #dotReadsLineBreaks = false;

  constructor({ source, ignoreCase }: { source: string; ignoreCase: boolean }) {
    this.#source = source;
    this.#ignoreCase = ignoreCase;
  }

  read(): PatternNode {
    const flags = /^\(\?([ims]{1,3})\)/.exec(this.#source);
    if (flags) {
      this.#at = flags[0].length;
      this.#setFlags(flags[1] ?? "");
    }
    const node = this.#either();
    if (this.#at < this.#source.length) throw new LinearPatternError("A ) has no ( before it");
    return node;
  }

  #setFlags(flags: string): void {
    if (flags.includes("i")) this.#ignoreCase = true;
    if (flags.includes("s")) this.#dotReadsLineBreaks = true;
  }

  #next(): string {
    return this.#source.charAt(this.#at);
  }

  #rest(): string {
    return this.#source.slice(this.#at);
  }

  #either(): PatternNode {
    const items = [this.#sequence()];
    while (this.#next() === "|") {
      this.#at += 1;
      items.push(this.#sequence());
    }
    return items.length === 1 && items[0] ? items[0] : { kind: "either", items };
  }

  #sequence(): PatternNode {
    const items: PatternNode[] = [];
    while (this.#at < this.#source.length && this.#next() !== "|" && this.#next() !== ")") {
      items.push(this.#repeated(this.#item()));
    }
    return { kind: "sequence", items };
  }

  #item(): PatternNode {
    const character = this.#next();
    switch (character) {
      case "(":
        return this.#group();
      case "[":
        return this.#characterClass();
      case "\\":
        return this.#escape();
      case "^":
      case "$":
        this.#at += 1;
        return this.#assertion(character === "^" ? "line_start" : "line_end");
      case ".":
        this.#at += 1;
        return this.#atom(this.#dotReadsLineBreaks ? String.raw`[\s\S]` : ".");
      case "*":
      case "+":
      case "?":
      case "{":
        throw new LinearPatternError(`A ${character} has nothing to repeat: write \\${character}`);
      default:
        this.#at += 1;
        return this.#atom(/[\]}/]/.test(character) ? `\\${character}` : character);
    }
  }

  #atom(source: string): PatternNode {
    return { kind: "atom", atom: { source, ignoreCase: this.#ignoreCase } };
  }

  #assertion(type: AssertionType): PatternNode {
    return { kind: "assertion", type, ignoreCase: this.#ignoreCase };
  }

  #group(): PatternNode {
    const opening = /^\((?:\?(?:([ims]{0,3}):|<(?![=!])\w{1,40}>)|(?!\?))/.exec(this.#rest());
    if (!opening) {
      throw new LinearPatternError(
        "Lookahead, lookbehind and other special groups are not supported",
      );
    }
    this.#nesting += 1;
    if (this.#nesting > MAX_NESTING) throw new LinearPatternError("The groups nest too deep");
    const outer = { ignoreCase: this.#ignoreCase, dot: this.#dotReadsLineBreaks };
    this.#at += opening[0].length;
    this.#setFlags(opening[1] ?? "");
    const node = this.#either();
    if (this.#next() !== ")") throw new LinearPatternError("A ( is never closed");
    this.#at += 1;
    this.#nesting -= 1;
    this.#ignoreCase = outer.ignoreCase;
    this.#dotReadsLineBreaks = outer.dot;
    return node;
  }

  #characterClass(): PatternNode {
    const [written] = /^\[(?:[^\]\\]|\\[^])*\]/.exec(this.#rest()) ?? [];
    if (written === undefined) throw new LinearPatternError("A [ is never closed");
    this.#at += written.length;
    // JavaScript refuses an escape of a sign that needs none, such as \' or \", in this mode.
    const source = written.replaceAll(/\\([^])/g, (escape, sign: string) =>
      /[\w^$\\.*+?()[\]{}|/-]/.test(sign) ? escape : sign,
    );
    return this.#atom(source.replaceAll(/(?<=[^\\])\[/g, String.raw`\[`));
  }

  #escape(): PatternNode {
    const assertion = ASSERTION_ESCAPES.get(this.#source.charAt(this.#at + 1));
    if (assertion) {
      this.#at += 2;
      return this.#assertion(assertion);
    }
    const [escape] = ESCAPE.exec(this.#rest()) ?? [];
    if (escape === undefined) {
      const written = this.#source.slice(this.#at, this.#at + 2);
      throw new LinearPatternError(
        /^\\[1-9k]/.test(written)
          ? "Back references are not supported"
          : `The escape ${written} is not known`,
      );
    }
    this.#at += escape.length;
    const isNeeded = /^\\[\w^$\\.*+?()[\]{}|/]/.test(escape);
    return this.#atom(isNeeded ? escape : escape.slice(1));
  }

  #repeated(item: PatternNode): PatternNode {
    const written = /^(?:[*+?]|\{(\d{1,5})(?:(,)(\d{0,5}))?\})(\??)/.exec(this.#rest());
    if (!written) return item;
    if (item.kind === "assertion") throw new LinearPatternError("An edge cannot be repeated");
    this.#at += written[0].length;
    if (/^[*+?{]/.test(this.#rest())) {
      throw new LinearPatternError("A repeat cannot be repeated: put it in a group");
    }
    const { least, most } = countsOf(written);
    const counted = [least, most].filter(Number.isFinite);
    if (counted.some((count) => count > MAX_COUNT)) {
      throw new LinearPatternError(`A counted repeat may not pass ${MAX_COUNT}`);
    }
    if (least > most) throw new LinearPatternError("A repeat ends below where it starts");
    return { kind: "repeat", item, least, most, isLazy: written[4] === "?" };
  }
}

function countsOf([written, from, comma, to]: RegExpExecArray): { least: number; most: number } {
  if (from !== undefined) {
    const least = Number(from);
    if (comma === undefined) return { least, most: least };
    return { least, most: to ? Number(to) : Number.POSITIVE_INFINITY };
  }
  return {
    least: written.startsWith("+") ? 1 : 0,
    most: written.startsWith("?") ? 1 : Number.POSITIVE_INFINITY,
  };
}

/** @throws {LinearPatternError} for what is no pattern, or none a linear engine can run */
export function parseLinearPattern(input: { source: string; ignoreCase: boolean }): PatternNode {
  if (HALF_CHARACTER.test(input.source)) {
    throw new LinearPatternError("Emoji and other rare characters are not supported");
  }
  return new SyntaxReader(input).read();
}

/** Whether the pattern can match an empty text, which would match everywhere. */
export function matchesNothing(node: PatternNode): boolean {
  switch (node.kind) {
    case "atom":
      return false;
    case "assertion":
      return true;
    case "sequence":
      return node.items.every(matchesNothing);
    case "either":
      return node.items.some(matchesNothing);
    case "repeat":
      return node.least === 0 || matchesNothing(node.item);
  }
}
