/**
 * Incomplete copies of one stored cell: its text replaced by a placeholder, its costs left out,
 * or both. A save that carries such a copy keeps the stored cell.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import type { TargetRowMetadata } from "@langwatch/experiment-contract";
import { z } from "zod";

/** What stands in for a text that was left out. */
export const PLACEHOLDER_TEXT = "[REDACTED]";

export type Fields = Record<string, unknown>;
type Metadata = TargetRowMetadata | null | undefined;
type CellError = string | null | undefined;

const fieldsSchema = z.record(z.string(), z.unknown());

/** The fields of a verdict that are not text. */
export const VERDICT_FIELDS: ReadonlySet<string> = new Set([
  "status",
  "passed",
  "score",
  "label",
  "cost",
]);

/** Where a provider's raw answer says what it spent. */
const COST_KEYS: ReadonlySet<string> = new Set([
  "cost",
  "total_cost",
  "response_cost",
  "usage",
  "_hidden_params",
]);

export const fieldsOf = (value: unknown): Fields | null => {
  const parsed = fieldsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

export const textAsPlaceholder = (text: string | null | undefined): string | null | undefined =>
  text === null || text === undefined ? text : PLACEHOLDER_TEXT;

/** The same fields with their values replaced: the names stay, so a row never reads as empty. */
export const fieldsAsPlaceholders = (fields: Fields): Fields =>
  Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [
      name,
      value === null || value === undefined ? value : PLACEHOLDER_TEXT,
    ]),
  );

/** A provider's raw answer without its own cost fields. Any other shape is left as it is. */
export function bodyWithoutCosts(body: unknown): unknown {
  const fields = fieldsOf(body);
  if (!fields) return body;
  return Object.fromEntries(Object.entries(fields).filter(([name]) => !COST_KEYS.has(name)));
}

export function verdictWithoutCost(verdict: unknown): unknown {
  const fields = fieldsOf(verdict);
  if (!fields) return verdict;
  const { cost: _cost, ...rest } = fields;
  return "raw_response" in rest
    ? { ...rest, raw_response: bodyWithoutCosts(rest.raw_response) }
    : rest;
}

export function outputWithoutText(output: unknown): unknown {
  if (output === null || output === undefined) return output;
  const fields = fieldsOf(output);
  return fields ? fieldsAsPlaceholders(fields) : PLACEHOLDER_TEXT;
}

/** A coded failure and the raw answer go with the explanation. A failed verdict still says so. */
export function verdictWithoutText(verdict: unknown): unknown {
  const fields = fieldsOf(verdict);
  if (!fields) return outputWithoutText(verdict);
  const { domainError, raw_response: _rawResponse, reason: _reason, ...rest } = fields;
  const kept = Object.entries(rest).filter(([name]) => VERDICT_FIELDS.has(name));
  return {
    ...fieldsAsPlaceholders(rest),
    ...(domainError ? { details: PLACEHOLDER_TEXT } : {}),
    ...("traceback" in rest ? { traceback: [] } : {}),
    ...Object.fromEntries(kept),
  };
}

export function metadataWithoutCost(metadata: Metadata): Metadata {
  if (!metadata) return metadata;
  const { cost: _cost, ...rest } = metadata;
  return rest;
}

export function metadataWithoutText(metadata: Metadata): Metadata {
  if (!metadata) return metadata;
  const { domainError: _domainError, ...rest } = metadata;
  return rest;
}

/** A failed cell keeps an error, one that failed with a code only included. */
export const errorWithoutText = (error: CellError, metadata: Metadata): CellError =>
  metadata?.domainError ? PLACEHOLDER_TEXT : textAsPlaceholder(error);

/** Fields in one order and without the empty ones: a stored value may list them in another. */
function inOneOrder(_name: string, held: unknown): unknown {
  const fields = fieldsOf(held);
  if (!fields) return held ?? undefined;
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([, value]) => value !== null && value !== undefined)
      .toSorted(([one], [other]) => (one < other ? -1 : 1)),
  );
}

/** A value as text, the same for any two that say the same. One left out and a null do. */
export const valueKey = (value: unknown): string => JSON.stringify({ value }, inOneOrder);

export function isSameValue(one: unknown, other: unknown): boolean {
  const [left, right] = [one ?? null, other ?? null];
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object") return false;
  return valueKey(left) === valueKey(right);
}

/** Whether a value holds placeholders where its text was, so it is no result of its own. */
export function holdsPlaceholder({
  value,
  isVerdict,
}: {
  value: unknown;
  isVerdict: boolean;
}): boolean {
  if (value === PLACEHOLDER_TEXT) return true;
  const fields = fieldsOf(value);
  if (!fields) return false;
  if (isVerdict && fields.details === PLACEHOLDER_TEXT) return true;
  const held = Object.values(fields).filter((field) => field !== null && field !== undefined);
  return held.length > 0 && held.every((field) => field === PLACEHOLDER_TEXT);
}
