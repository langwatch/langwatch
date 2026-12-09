/** The character an escape stands for, by its letter or its `\u` digits. */
const ESCAPED: ReadonlyMap<string, string> = new Map([
  ["n", "\n"],
  ["t", "\t"],
  ["r", "\r"],
  ["000a", "\n"],
  ["0009", "\t"],
  ["000d", "\r"],
]);

/** A run of escaped line breaks and tabs, or an escaped backslash, which passes whole. */
const ESCAPE_RUN = /(?:\\(?:[ntr]|u000[aAdD9]|\\[ntr]))+|\\\\/g;

/** One escape of a run. */
const ESCAPE = /\\+(?:u(000[aAdD9])|([ntr]))/g;

/**
 * `text` as the PII model reads a cut piece of escaped JSON (saas `domain/escapes.go`): `\n`,
 * `\t`, `\r`, their `\u` and double-escaped forms read as spaces and then the character. An
 * offset of the answer is the same offset of `text`.
 */
export function readEscapedLineBreaks(text: string): string {
  if (!text.includes("\\")) return text;
  return text.replace(ESCAPE_RUN, (run) => {
    if (run === "\\\\") return run;
    const read = Array.from(
      run.matchAll(ESCAPE),
      ([, digits, letter]) => ESCAPED.get(digits?.toLowerCase() ?? letter ?? "") ?? "",
    );
    return read.join("").padStart(run.length);
  });
}
