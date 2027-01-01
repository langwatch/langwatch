/**
 * Whether a word of a text belongs to code, not prose, and whether it is part of a full name.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import type { NameToken } from "./pii-name-tokens.rules.ts";

/** The most ordinary a word can be: "she", "was", "late". */
export const EVERYDAY = 3;

/**
 * Part of an identifier, an address on the web, a path or a call: "John_id", "a.Brown", "Map(".
 * A full name in a path or before a file's ending is one still: "/Julia Brandt/notes.txt".
 */
export function isInCode({
  text,
  tokens,
  at,
}: {
  text: string;
  tokens: readonly NameToken[];
  at: number;
}): boolean {
  const token = tokens[at];
  if (!token) return true;
  const after = text[token.end] ?? "";
  const before = text[token.start - 1] ?? "";
  if (/[_@$\d]/.test(after) || /[_@$\d]/.test(before)) return true;
  const isWhole = isFullName({ tokens, at });
  if (!isWhole && (after === "\\" || after === "/" || before === "/")) return true;
  if (after === "(") return true;
  if (after === "." && /[\p{L}\d]/u.test(text[token.end + 1] ?? ""))
    return !isWhole && token.shape !== "initial" && !startsSentence({ text, tokens, at: at + 1 });
  const isAfterDot = before === "." && /[\p{L}\d]/u.test(text[token.start - 2] ?? "");
  if (!isAfterDot || isWhole || tokens[at - 1]?.shape === "initial") return false;
  return token.facts.ordinary === EVERYDAY || !startsSentence({ text, tokens, at });
}

/** "late.She was": a sentence with no space before it, not the "Client" of "User.Client". */
function startsSentence({
  text,
  tokens,
  at,
}: {
  text: string;
  tokens: readonly NameToken[];
  at: number;
}): boolean {
  const [last, first, second] = [tokens[at - 1], tokens[at], tokens[at + 1]];
  if (!last || !first || first.shape !== "capitalised" || text[first.end] !== " ") return false;
  if (isFullName({ tokens, at: at - 1 })) return true;
  if (second?.shape !== "small") return false;
  return [last, first].some(({ facts, shape }) => facts.ordinary === EVERYDAY && shape !== "camel");
}

/** Whether a word is the first name or the surname of a full name. */
export function isFullName({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  const [left, token, right] = [tokens[at - 1], tokens[at], tokens[at + 1]];
  if (!token) return false;
  if (left && isNamePair({ left, right: token })) return true;
  return !!right && isNamePair({ left: token, right });
}

/** A common first name and a common surname beside each other, in either order. */
export function isNamePair({ left, right }: { left: NameToken; right: NameToken }): boolean {
  if (!/^[ -]$/.test(right.gap)) return false;
  if (![left, right].every(({ shape }) => shape.startsWith("capital"))) return false;
  const [a, b] = [left.facts, right.facts];
  // A product may be a first name beside a surname, "Claude Moreau", and is no surname itself.
  const isGivenFirst = a.given >= 2 && b.surname >= 2 && right.cue !== "term";
  return isGivenFirst || (a.surname >= 2 && b.given >= 2 && left.cue !== "term");
}
