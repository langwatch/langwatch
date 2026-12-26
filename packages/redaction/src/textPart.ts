import { type JsonReading, rangeInView } from "./jsonEscapes.ts";

type Range = { start: number; end: number };

/**
 * How far one pass over a text has come, in positions of the whole text. A pattern goes on where
 * its last match ended, so parts read one after another find what one scan of the text would.
 */
export class ScanProgress<Value extends Range> {
  readonly readTo = new Map<unknown, number>();
  /** Values found so far that start past the part they were found in. */
  pending: Value[] = [];
  /** Phone numbers and IBANs that reach past the last part. */
  phones: Value[] = [];
  ibans: Value[] = [];
  /** Where the run of address characters over the end of the last part ends. */
  addressRunEnd = -1;
}

type TextPartInput<Value extends Range> = {
  text: string;
  offset?: number;
  from?: number;
  until?: number;
  /** A longer text that holds `text` at `offset`. */
  whole?: string;
  progress?: ScanProgress<Value>;
};

/**
 * The part `[from, until)` of a text, whose values the detectors report. `text` is that part with
 * what stands around it, from `offset` of the whole text on. All positions are in `text`.
 */
export class TextPart<Value extends Range> {
  readonly text: string;
  readonly from: number;
  readonly until: number;
  readonly progress: ScanProgress<Value>;
  /** The longest text known around the part, and where `text` starts in it. */
  readonly around: string;
  readonly textAt: number;
  private readonly offset: number;

  constructor({ text, offset = 0, from = 0, until = Infinity, ...rest }: TextPartInput<Value>) {
    this.text = text;
    this.offset = offset;
    this.from = from;
    this.until = until;
    this.around = rest.whole ?? text;
    this.textAt = rest.whole === undefined ? 0 : offset;
    this.progress = rest.progress ?? new ScanProgress<Value>();
  }

  /** The same part with other text, as long, in place of its own. */
  withText(text: string): TextPart<Value> {
    const { offset, from, until, progress } = this;
    return new TextPart<Value>({ text, offset, from, until, progress });
  }

  holds(index: number): boolean {
    return index >= this.from && index < this.until;
  }

  /** Where the scan named `key` goes on: after its last match, and not before this part. */
  startOf(key: unknown): number {
    return Math.max(this.from, (this.progress.readTo.get(key) ?? 0) - this.offset);
  }

  readTo(key: unknown, index: number): void {
    this.progress.readTo.set(key, index + this.offset);
  }

  /** The matches of a global pattern that start in this part. */
  matchesOf(regex: RegExp): RegExpExecArray[] {
    const matches: RegExpExecArray[] = [];
    const pattern = new RegExp(regex);
    pattern.lastIndex = this.startOf(regex);
    let match = pattern.exec(this.text);
    while (match !== null && match.index < this.until) {
      matches.push(match);
      this.readTo(regex, pattern.lastIndex);
      match = pattern.exec(this.text);
    }
    return matches;
  }

  /** The text of a range, which may reach past `text`. */
  slice({ start, end }: Range): string {
    return this.around.slice(this.textAt + start, this.textAt + end);
  }

  /** Ranges of the whole text as ranges of `text`. */
  within<T extends Range>(ranges: readonly T[]): T[] {
    return moved(ranges, -this.offset);
  }

  /** Ranges of `text` as ranges of the whole text. */
  inWhole<T extends Range>(ranges: readonly T[]): T[] {
    return moved(ranges, this.offset);
  }
}

function moved<T extends Range>(ranges: readonly T[], by: number): T[] {
  return ranges.map((range) => ({ ...range, start: range.start + by, end: range.end + by }));
}

/** A reading of a text, and how far the detectors are in it. */
export type ReadingScan<Value extends Range> = {
  reading: JsonReading;
  progress: ScanProgress<Value>;
};

/** The part `range` of the text as sent in one reading of it, with `reach` more on either side. */
export function partOfReading<Value extends Range>({
  scan: { reading, progress },
  range,
  reach,
}: {
  scan: ReadingScan<Value>;
  range: Range;
  reach: number;
}): TextPart<Value> {
  const { text, view } = reading;
  const own = rangeInView(reading, range);
  const { start, end } = rangeInView(reading, {
    start: Math.max(0, range.start - reach),
    end: Math.min(text.length, range.end + reach),
  });
  return new TextPart<Value>({
    text: view.slice(start, end),
    whole: view,
    offset: start,
    from: own.start - start,
    until: range.end === text.length ? Infinity : own.end - start,
    progress,
  });
}
