/**
 * Words that are part of an identifier, never a person or a place: a model id, a setting, a
 * tool, a package, a host, a path. Spec: modules/data-privacy/specs/pii-local-names.feature
 */

/** A word and where it stands in its text. */
type PlacedWord = Readonly<{ text: string; start: number; end: number }>;

/** The characters an identifier is written with, and how far around a word they are read. */
const IDENTIFIER_CHARACTER = /[\p{L}\p{M}\p{N}_./:@-]/u;
const REACH = 64;

/** The start of a path such as C:\Users\, its backslashes escaped or not, up to a word. */
const WINDOWS_PATH = /\b[A-Za-z]:\\[^\s"]{0,64}$/;

/** A JSON key whose value is an identifier: "model", "tool_name", "id". */
const IDENTIFIER_KEY =
  /["_. -](?:model|engine|provider|tool|function|method|type|kind|id|service|package|library|framework|class|format|version|deployment|status)(?:[_ -]?(?:name|id))?\\*"/;

/** A key whose value is a model, a tool, a file or a company: "Claude Sonnet 4.5", "Jenkins". */
const PRODUCT_KEY =
  /["_. -](?:(?:model|engine|tool|function|package|library|framework)(?:[_ -]?(?:name|id))?|(?:product|company|organi[sz]ation|brand|project|repo(?:sitory)?|file|app)[_ -]?name)\\*"/;

const NAME_KEY = /^\\*"name\\*"/;

/** What stands before the "name" key of a tool: `"function":{` or `"type":"function",`. */
const TOOL_BEFORE = /"(?:function|tool\w{0,10}|model)\\*" ?[:,] ?\{? ?$/;

/** The unbroken row of identifier characters around a word, cut at 64 to each side. */
function rowAround({ text, start, end }: PlacedWord): { before: string; after: string } {
  let from = start;
  let until = end;
  while (from > start - REACH && IDENTIFIER_CHARACTER.test(text[from - 1] ?? " ")) from -= 1;
  while (until < end + REACH && IDENTIFIER_CHARACTER.test(text[until] ?? " ")) until += 1;
  return { before: text.slice(from, start), after: text.slice(end, until) };
}

/**
 * Whether a word is part of an identifier: "claude" of "claude-sonnet-4-5" and "Llama" of
 * "Meta-Llama-3-8B", not "Jean-Pierre", nor a word in small letters that stands on its own.
 */
export function isInIdentifier({
  isSmall,
  ...word
}: PlacedWord & Readonly<{ isSmall: boolean }>): boolean {
  const { text, start, end } = word;
  if (text[end] === "=") return true;
  if (text[start - 1] === "\\")
    return WINDOWS_PATH.test(text.slice(Math.max(0, start - REACH), start));
  if (!/[./-]/.test(text[start - 1] ?? "") && !/[./-]/.test(text[end] ?? "")) return false;
  const { before, after } = rowAround(word);
  if (isSmall && (/[\p{L}\p{N}][./-]$/u.test(before) || /^[./-][\p{L}\p{N}]/u.test(after))) {
    return true;
  }
  const row = before + after;
  return /\d/.test(row) && (row.match(/[-_]/g)?.length ?? 0) >= 2;
}

/** Whether a JSON key says its value is an identifier; `before` is the text up to the key. */
export function isIdentifierKey({ key, before }: { key: string; before: string }): boolean {
  return IDENTIFIER_KEY.test(key) || isNameOfTool({ key, before });
}

/** Whether a JSON key says its value is the name of a model, a tool or a package. */
export function isProductKey({ key, before }: { key: string; before: string }): boolean {
  return PRODUCT_KEY.test(key) || isNameOfTool({ key, before });
}

function isNameOfTool({ key, before }: { key: string; before: string }): boolean {
  return NAME_KEY.test(key) && TOOL_BEFORE.test(before.replace(/\s+/g, " "));
}

/** Whether a word stands in the text between quotes that is the value of the key before it. */
export function isInValueOf({
  text,
  keyEnd,
  start,
}: {
  text: string;
  keyEnd: number;
  start: number;
}): boolean {
  if (start - keyEnd > REACH) return false;
  return /^\s*\\*"[^"\n]*$/.test(text.slice(keyEnd, start));
}

/** Whether a word is all there is between two quotes. */
export function isWholeValue({ text, start, end }: PlacedWord): boolean {
  return text[start - 1] === '"' && /^\\*"/.test(text.slice(end, end + 8));
}
