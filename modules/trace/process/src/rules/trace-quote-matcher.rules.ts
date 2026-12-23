const PREFIX_LENGTH = 8;
/** Below this many quotes, searching the text for each one is the faster way. */
const MIN_INDEXED_QUOTES = 64;

/** The quotes in order, without any that opens with another: finding the shorter one is enough. */
function sortedWithoutExtensions(quotes: readonly string[]): string[] {
  const kept: string[] = [];
  for (const quote of [...quotes].toSorted()) {
    const last = kept.at(-1);
    if (last === undefined || !quote.startsWith(last)) kept.push(quote);
  }

  return kept;
}

/**
 * Whether a text opens with one of the quotes. In a sorted list where none opens with another, only
 * the last quote that sorts at or before the text can, so a prefix they all share costs nothing.
 */
function opensWithQuote(text: string, sorted: readonly string[]): boolean {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((sorted[middle] ?? "") <= text) low = middle + 1;
    else high = middle;
  }
  const candidate = sorted[low - 1];

  return candidate !== undefined && text.startsWith(candidate);
}

/**
 * Whether a text carries any of the quotes. Many quotes are indexed by how they start, so a long
 * text is read once instead of once per quote (a trace can have thousands of steps).
 */
export function createQuoteMatcher(quotes: readonly string[]): (text: string) => boolean {
  if (quotes.length < MIN_INDEXED_QUOTES) {
    return (text) => quotes.some((quote) => text.includes(quote));
  }

  const short = quotes.filter((quote) => quote.length < PREFIX_LENGTH);
  const byPrefix = new Map<string, string[]>();
  const long = quotes.filter((quote) => quote.length >= PREFIX_LENGTH);
  for (const quote of sortedWithoutExtensions(long)) {
    const prefix = quote.slice(0, PREFIX_LENGTH);
    const held = byPrefix.get(prefix);
    if (held) held.push(quote);
    else byPrefix.set(prefix, [quote]);
  }

  return (text) => {
    if (short.some((quote) => text.includes(quote))) return true;
    for (let index = 0; index + PREFIX_LENGTH <= text.length; index += 1) {
      const candidates = byPrefix.get(text.slice(index, index + PREFIX_LENGTH));
      if (candidates && opensWithQuote(text.slice(index), candidates)) return true;
    }

    return false;
  };
}
