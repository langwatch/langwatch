import { setImmediate as nextTurn } from "node:timers/promises";

import type { ResolvedDataPrivacy } from "@langwatch/data-privacy-contract";
import { collectOtlpStringRefs, type OtlpStringRef, type OtlpTooDeepRef } from "@langwatch/otlp";
import type { OtlpKeyValue } from "@langwatch/otlp/trace-request";
import { SECRETS_REDACTION_MARKER } from "@langwatch/redaction";
import { masksAttributeWhole, redactAttributeInTurns } from "@langwatch/redaction/pii";

/** Lists and objects nested deeper are not walked (offset-json.rules.ts); the floor masks them. */
export const MAX_NESTED_VALUE_DEPTH = 64;

/** Texts read between two turns of the event loop: each short text costs tens of microseconds. */
const TEXTS_PER_TURN = 200;

/** One text inside a list or object attribute value, under the name of its nearest entry. */
export type NestedText = Readonly<{
  name: string;
  text: string;
  owner: Record<string, unknown>;
  /** Stores a changed text in place; an unchanged one stays as sent. */
  write: (text: string) => void;
}>;

/** What one walk of a list or object value found: its texts and the parts past the limit. */
export type NestedValue = Readonly<{ texts: NestedText[]; tooDeep: OtlpTooDeepRef[] }>;

function leafText({ owner, attributeName }: OtlpStringRef, fallback: string): NestedText[] {
  const text = owner.stringValue;
  if (typeof text !== "string" || text.length === 0) return [];
  const write = (next: string) => {
    if (next !== text) owner.stringValue = next;
  };
  return [{ owner, name: attributeName ?? fallback, text, write }];
}

/**
 * Every non-empty text inside an attribute's list or object value, in one walk; none for text.
 * Below an entry whose name `keepsName` accepts, every text keeps that name.
 */
export function nestedValueOf(
  attribute: OtlpKeyValue,
  keepsName?: (name: string) => boolean,
): NestedValue {
  const { arrayValue, kvlistValue } = attribute.value;
  const tooDeep: OtlpTooDeepRef[] = [];
  if (!arrayValue && !kvlistValue) return { texts: [], tooDeep };
  const refs: OtlpStringRef[] = [];
  collectOtlpStringRefs({
    value: { arrayValue, kvlistValue },
    prefix: attribute.key,
    refs,
    attributeName: attribute.key,
    limit: { depth: MAX_NESTED_VALUE_DEPTH, tooDeep },
    keepsName,
  });
  return { texts: refs.flatMap((ref) => leafText(ref, attribute.key)), tooDeep };
}

/** Replaces each part past the depth limit with the secret marker, so none is stored unscanned. */
export function maskTooDeep(tooDeep: readonly OtlpTooDeepRef[]): void {
  for (const { owner, key } of tooDeep) {
    owner[key] = null;
    owner.stringValue = SECRETS_REDACTION_MARKER;
  }
}

/** A name check that judges each name once per value. */
function judgedOnce(judge: (name: string) => boolean): (name: string) => boolean {
  const judged = new Map<string, boolean>();
  return (name) => {
    const known = judged.get(name);
    if (known !== undefined) return known;
    const verdict = judge(name);
    judged.set(name, verdict);
    return verdict;
  };
}

/**
 * The in-process floor over a list or object value, in place: each text by a text attribute's
 * rules, under its entry's name. A secret attribute or entry name masks all of it below, and a
 * part nested past the depth limit is masked whole.
 */
export async function redactNestedValueNative({
  attribute,
  policy,
  compiled,
}: {
  attribute: OtlpKeyValue;
  policy: ResolvedDataPrivacy;
  compiled: {
    secrets: readonly RegExp[] | undefined;
    piiExceptions: readonly RegExp[] | undefined;
  };
}): Promise<void> {
  const { arrayValue, kvlistValue } = attribute.value;
  if (!arrayValue && !kvlistValue) return;
  if (masksAttributeWhole({ key: attribute.key, policy })) {
    attribute.value = { stringValue: SECRETS_REDACTION_MARKER };
    return;
  }
  const isSecretName = judgedOnce((name) => masksAttributeWhole({ key: name, policy }));
  const { texts, tooDeep } = nestedValueOf(attribute, isSecretName);
  maskTooDeep(tooDeep);
  for (const [index, nested] of texts.entries()) {
    if (index > 0 && index % TEXTS_PER_TURN === 0) await nextTurn();
    const { text } = await redactAttributeInTurns({
      key: nested.name,
      value: nested.text,
      policy,
      compiledSecretPatterns: compiled.secrets,
      compiledPiiExceptions: compiled.piiExceptions,
    });
    nested.write(text);
  }
}
