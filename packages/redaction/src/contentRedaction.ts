/**
 * The NATIVE (in-process) redaction passes for one resolved policy — the
 * only declaration, so every scrubber imports this one. Reads the policy
 * structurally to dodge a `@langwatch/data-privacy-contract` import cycle.
 */

import {
  compilePiiExceptPatterns,
  ESSENTIAL_PII_ENTITIES,
  type EssentialPiiOptions,
  maskEssentialPii,
} from "./essentialPii.ts";
import { reservesTraceAddress } from "./identifierHoldout.ts";
import { mayHoldJson, TextScan } from "./jsonEscapes.ts";
import { inOneGo, inTurns, pauseIn, type ScanSteps } from "./scanSteps.ts";
import {
  compileSecretPatterns,
  isSensitiveAttributeKey,
  redactSecretsInText,
  secretRules,
  SECRETS_REDACTION_MARKER,
  SHAPE_ONLY_SECRET_RULE_IDS,
} from "./secrets.ts";

/**
 * The resolved data-privacy policy, as the native passes read it. Structural
 * on purpose: `ResolvedDataPrivacy` from `@langwatch/data-privacy-contract`
 * satisfies this, and so does the app's own copy, without either importing the other.
 */
export type RedactionPolicy = Readonly<{
  pii: Readonly<{
    level: "disabled" | "essential" | "strict" | "custom";
    entities: readonly string[];
    exceptPatterns: readonly string[];
  }>;
  secrets: Readonly<{ enabled: boolean; customPatterns: readonly string[] }>;
}>;

const NATIVE_PII_ENTITY_SET: ReadonlySet<string> = new Set(ESSENTIAL_PII_ENTITIES);

/**
 * Native essential identifiers a resolved policy redacts in-process: `"all"`
 * for essential/strict, the selected subset for custom, `null` when
 * disabled. Names/locations aren't returned — the caller routes those to the analysis service.
 */
export function nativePiiEntitiesForPolicy(policy: RedactionPolicy): "all" | string[] | null {
  switch (policy.pii.level) {
    case "disabled":
      return null;
    case "essential":
    case "strict":
      return "all";
    case "custom":
      return policy.pii.entities.filter((entity) => NATIVE_PII_ENTITY_SET.has(entity));
  }
}

type RedactedText = { text: string; redactedCount: number };

/** The passes over text that may hold JSON: every one marks its ranges, applied at the end. */
function* redactJsonText({
  text,
  isStrict,
  secretOptions,
  piiOptions,
}: {
  text: string;
  isStrict: boolean;
  secretOptions: Parameters<typeof secretRules>[0] | null;
  piiOptions: EssentialPiiOptions | null;
}): ScanSteps<RedactedText> {
  const scan = new TextScan(text);
  let redactedCount = secretOptions ? scan.replace(secretRules(secretOptions)) : 0;
  if (piiOptions) redactedCount += yield* maskEssentialPii({ scan, ...piiOptions });
  if (isStrict) {
    const edits = scan.edits.length;
    redactedCount += scan.maskJoinedPasswords(SECRETS_REDACTION_MARKER);
    // A password masked with the text after it may end inside a number, so look once more.
    if (scan.edits.length > edits && piiOptions) yield* maskEssentialPii({ scan, ...piiOptions });
  }
  yield* pauseIn(text);
  return { text: scan.redacted(), redactedCount };
}

/** One string to redact; `shouldTreatAsIdentifier` exempts values that joins rely on. */
export type NativeStringInput = {
  text: string;
  policy: RedactionPolicy;
  compiledSecretPatterns?: readonly RegExp[];
  compiledPiiExceptions?: readonly RegExp[];
  isAttributeValue?: boolean;
  skipSecretRuleIds?: readonly string[];
  shouldTreatAsIdentifier?: boolean;
};

/**
 * Runs secrets then essential PII, the floor even at `strict` — scrubbed
 * here so nothing leaks while the external names/locations service is unreachable.
 */
export function redactStringNative(input: NativeStringInput): RedactedText {
  return inOneGo(redactString(input));
}

/** `redactStringNative` for a server: a long text gives the event loop a turn between slices. */
export function redactStringInTurns(input: NativeStringInput): Promise<RedactedText> {
  return inTurns(redactString(input));
}

function* redactString({
  text,
  policy,
  compiledSecretPatterns,
  compiledPiiExceptions,
  isAttributeValue = false,
  skipSecretRuleIds,
  shouldTreatAsIdentifier = false,
}: NativeStringInput): ScanSteps<RedactedText> {
  const secretOptions = policy.secrets.enabled
    ? { customPatterns: compiledSecretPatterns, skipRuleIds: skipSecretRuleIds }
    : null;
  const piiEntities = nativePiiEntitiesForPolicy(policy);
  const piiOptions =
    piiEntities === "all" || piiEntities?.length
      ? {
          entities: piiEntities === "all" ? undefined : piiEntities,
          exceptPatterns: compiledPiiExceptions,
          isAttributeValue,
          shouldTreatAsIdentifier,
        }
      : null;

  if (typeof text === "string" && mayHoldJson(text)) {
    const isStrict = needsStrictAnalysis(policy);
    return yield* redactJsonText({ text, isStrict, secretOptions, piiOptions });
  }

  const secrets = secretOptions
    ? redactSecretsInText({ text, ...secretOptions })
    : { text, redactedCount: 0 };
  if (!piiOptions || typeof text !== "string" || text.length === 0) return secrets;
  const scan = new TextScan(secrets.text);
  const redactedCount = yield* maskEssentialPii({ scan, ...piiOptions });
  yield* pauseIn(text);
  return { text: scan.redacted(), redactedCount: secrets.redactedCount + redactedCount };
}

/**
 * True for a key that is `id`/ends `_id`/`.id` (any case) — the NAME decides,
 * since a record id is as random as a key and shape rules would redact it.
 * Only turns off {@link SHAPE_ONLY_SECRET_RULE_IDS} and the sensitive-name deny-list.
 */
export function isIdentifierAttributeName(key: string): boolean {
  const lower = key.toLowerCase();
  return lower === "id" || lower.endsWith("_id") || lower.endsWith(".id");
}

/** Whether `key` names a secret this policy redacts wholesale, regardless of shape. */
function isSensitiveSecretAttribute({
  policy,
  value,
  namesAnIdentifier,
  key,
}: {
  policy: RedactionPolicy;
  value: string;
  namesAnIdentifier: boolean;
  key: string;
}): boolean {
  if (value.length === 0) return false;
  if (namesAnIdentifier) return false;
  return masksAttributeWhole({ key, policy });
}

/** Whether this policy replaces an attribute of this NAME whole, whatever its value holds. */
export function masksAttributeWhole({
  key,
  policy,
}: {
  key: string;
  policy: RedactionPolicy;
}): boolean {
  return policy.secrets.enabled && !isIdentifierAttributeName(key) && isSensitiveAttributeKey(key);
}

/**
 * Redact one attribute. A NAME the deny-list recognizes as sensitive replaces
 * the whole value regardless of shape; otherwise it runs the normal native
 * passes. An identifier-named key ({@link isIdentifierAttributeName}) skips both.
 */
export function redactAttributeNative(input: NativeAttributeInput): RedactedText {
  return inOneGo(redactAttribute(input));
}

/** `redactAttributeNative` for a server, as `redactStringInTurns` is. */
export function redactAttributeInTurns(input: NativeAttributeInput): Promise<RedactedText> {
  return inTurns(redactAttribute(input));
}

export type NativeAttributeInput = {
  key: string;
  value: string;
  policy: RedactionPolicy;
  compiledSecretPatterns?: readonly RegExp[];
  compiledPiiExceptions?: readonly RegExp[];
};

function* redactAttribute({
  key,
  value,
  policy,
  compiledSecretPatterns,
  compiledPiiExceptions,
}: NativeAttributeInput): ScanSteps<RedactedText> {
  const reservesAnAddress = reservesTraceAddress({ key, value });
  const namesAnIdentifier = isIdentifierAttributeName(key);

  if (isSensitiveSecretAttribute({ policy, value, namesAnIdentifier, key })) {
    return { text: SECRETS_REDACTION_MARKER, redactedCount: 1 };
  }
  return yield* redactString({
    text: value,
    policy,
    skipSecretRuleIds: namesAnIdentifier ? SHAPE_ONLY_SECRET_RULE_IDS : undefined,
    shouldTreatAsIdentifier: reservesAnAddress,
    compiledSecretPatterns,
    compiledPiiExceptions,
    isAttributeValue: true,
  });
}

/**
 * Whether the resolved policy still needs the external analysis service after
 * the native passes (only the strict PII level does).
 */
export function needsStrictAnalysis(policy: RedactionPolicy): boolean {
  return policy.pii.level === "strict";
}

/**
 * Compile a resolved policy's custom secret patterns once, for reuse across all
 * of a span's strings.
 */
export function compilePolicySecretPatterns(policy: RedactionPolicy): RegExp[] {
  return compileSecretPatterns(policy.secrets.customPatterns);
}

/**
 * Compile a resolved policy's PII exception patterns once (anchored to full
 * matches), for reuse across all of a span's strings.
 */
export function compilePolicyPiiExceptions(policy: RedactionPolicy): RegExp[] {
  return compilePiiExceptPatterns(policy.pii.exceptPatterns);
}
