/**
 * A result column's name as words a reader can take for an axis title: `p95_seconds` reads
 * "p95 (seconds)", `error_rate_pct` reads "Error rate (%)".
 * @see modules/insight/specs/insight-inbox.feature
 */

/** Units a column name may end in, as the bracket after the measure names them. */
const UNIT_SUFFIXES: ReadonlyMap<string, string> = new Map([
  ["seconds", "seconds"],
  ["ms", "ms"],
  ["ns", "ns"],
  ["pct", "%"],
  ["percent", "%"],
  ["usd", "USD"],
  ["count", "count"],
  ["tokens", "tokens"],
]);

/** Words a reader knows only in capitals. */
const ACRONYMS: ReadonlyMap<string, string> = new Map([
  ["llm", "LLM"],
  ["id", "ID"],
  ["api", "API"],
]);

/** A percentile reads as written, so it is never capitalised: p50, p95, p99.9. */
const PERCENTILE = /^p\d+(?:\.\d+)?$/;

function wordsOf(name: string): string[] {
  return name
    .replaceAll(/([a-z\d])([A-Z])/g, "$1 $2")
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());
}

function capitalised(word: string): string {
  return PERCENTILE.test(word) ? word : `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
}

/**
 * snake_case and camelCase become words, the first one capitalised; a known unit at the end
 * becomes a bracket. A name with no words in it is returned as it is.
 */
export function humaniseColumnName(name: string): string {
  const words = wordsOf(name);
  const last = words.at(-1);
  const unit = words.length > 1 && last !== undefined ? UNIT_SUFFIXES.get(last) : undefined;
  const [first, ...rest] = (unit === undefined ? words : words.slice(0, -1)).map(
    (word) => ACRONYMS.get(word) ?? word,
  );
  if (first === undefined) return name;
  const measure = [capitalised(first), ...rest].join(" ");
  return unit === undefined ? measure : `${measure} (${unit})`;
}
