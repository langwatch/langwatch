/**
 * Numbered placeholders over placed findings: `[NAME_1]`, `[EMAIL_2]`. Numbering lives here only,
 * so the same value gets the same placeholder across every text of a request and across requests
 * that pass the mapping back. Spec: modules/data-privacy/specs/pii-redact-api.feature
 */
import { PII_PLACEHOLDER_PATTERN, type PiiRedactMapping } from "@langwatch/data-privacy-contract";

import { mergeOverlapping } from "./pii-analysis.rules.ts";
import type { PlacedFinding } from "./pii-finding-placement.rules.ts";
import { escapeTypedPlaceholders } from "./pii-typed-placeholder.rules.ts";

/** The model's entity names a reader would not guess, renamed; every other one keeps its name. */
const PLACEHOLDER_TYPES: Readonly<Record<string, string>> = {
  PERSON: "NAME",
  LOCATION: "ADDRESS",
  STREET_ADDRESS: "ADDRESS",
  EMAIL_ADDRESS: "EMAIL",
  PHONE_NUMBER: "PHONE",
  CREDIT_CARD: "CARD",
  IBAN_CODE: "IBAN",
  IP_ADDRESS: "IP",
};

/** The placeholder type of a model entity: renamed, or upper-cased with only letters, digits and _. */
export function placeholderTypeOf(entity: string): string {
  const upper = entity.toUpperCase();
  const renamed = PLACEHOLDER_TYPES[upper];
  if (renamed) return renamed;
  const cleaned = upper.replace(/[^A-Z0-9_]+/g, "_").replace(/^[^A-Z]+/, "");
  return cleaned || "PII";
}

/** One replaced span, on the text as it was sent. */
export type NumberedEntity = Readonly<{
  placeholder: string;
  type: string;
  index: number;
  start: number;
  end: number;
}>;

/** Which number each value of each type holds, and the next free number per type. */
class PlaceholderRegistry {
  readonly #numbers = new Map<string, Map<string, number>>();
  readonly #highest = new Map<string, number>();
  readonly mapping: Record<string, string> = {};

  constructor(prior: PiiRedactMapping | undefined) {
    for (const [placeholder, value] of Object.entries(prior ?? {})) {
      const match = PII_PLACEHOLDER_PATTERN.exec(placeholder);
      if (!match?.[1] || !match[2]) continue;
      const type = match[1];
      const number = Number(match[2]);
      this.mapping[placeholder] = value;
      this.#highest.set(type, Math.max(this.#highest.get(type) ?? 0, number));
      const values = this.#valuesOf(type);
      const known = values.get(value);
      if (known === void 0 || number < known) values.set(value, number);
    }
  }

  placeholderOf({ type, value }: { type: string; value: string }): string {
    const values = this.#valuesOf(type);
    const known = values.get(value);
    if (known !== void 0) return `[${type}_${known}]`;
    const number = (this.#highest.get(type) ?? 0) + 1;
    this.#highest.set(type, number);
    values.set(value, number);
    const placeholder = `[${type}_${number}]`;
    this.mapping[placeholder] = value;
    return placeholder;
  }

  #valuesOf(type: string): Map<string, number> {
    let values = this.#numbers.get(type);
    if (!values) {
      values = new Map();
      this.#numbers.set(type, values);
    }
    return values;
  }
}

/** The span without the whitespace at either end, or null when nothing else is in it. */
function trimmedSpan({ text, start, end }: { text: string; start: number; end: number }) {
  let from = start;
  let to = end;
  while (from < to && /\s/.test(text[from] ?? "")) from++;
  while (to > from && /\s/.test(text[to - 1] ?? "")) to--;
  return from < to ? { start: from, end: to } : null;
}

/**
 * Every text with its findings replaced by numbered placeholders, numbered in reading order
 * (text by text, start to end) after the prior mapping's numbers. Overlapping findings are one
 * placeholder, typed by the higher score.
 */
export function numberPlaceholders({
  texts,
  findings,
  mapping,
}: {
  texts: readonly string[];
  findings: readonly (readonly PlacedFinding[])[];
  mapping?: PiiRedactMapping | undefined;
}): { texts: string[]; mapping: Record<string, string>; entities: NumberedEntity[] } {
  const registry = new PlaceholderRegistry(mapping);
  const entities: NumberedEntity[] = [];
  const redacted = texts.map((text, index) => {
    const merged = mergeOverlapping(
      (findings[index] ?? []).map((finding) => ({
        entity_type: finding.entity,
        start: finding.start,
        end: finding.end,
        score: finding.score,
      })),
    );
    let out = "";
    let cursor = 0;
    for (const finding of merged) {
      const span = trimmedSpan({ text, start: Math.max(finding.start, cursor), end: finding.end });
      if (!span) continue;
      const type = placeholderTypeOf(finding.entity_type);
      const placeholder = registry.placeholderOf({
        type,
        value: text.slice(span.start, span.end),
      });
      entities.push({ placeholder, type, index, start: span.start, end: span.end });
      out += escapeTypedPlaceholders(text.slice(cursor, span.start)) + placeholder;
      cursor = span.end;
    }
    return out + escapeTypedPlaceholders(text.slice(cursor));
  });
  return { texts: redacted, mapping: registry.mapping, entities };
}
