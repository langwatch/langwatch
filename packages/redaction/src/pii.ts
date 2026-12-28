/** Server-side PII engines — too heavy for browser bundles. */

export {
  compilePiiExceptPatterns,
  ESSENTIAL_PII_ENTITIES,
  type EssentialPiiFinding,
  findEssentialPii,
  matchesPiiException,
  type PiiRedactionResult,
  type ProtectedRange,
  redactEssentialPiiInText,
  subtractProtectedRanges,
} from "./essentialPii.ts";
export { allReadings, applyEdits, mergeRanges, sourceRange, type TextEdit } from "./jsonEscapes.ts";
export { findStrictOnlyIds } from "./strictOnlyIds.ts";
export { aadhaarValid, cpfValid } from "./nationalIds.ts";
export { NATIONAL_ID_VALIDATORS } from "./nationalIdFormats.ts";
export {
  isHeldOutIdentifierAttribute,
  METADATA_SUBKEY_PREFIXES,
  isOpaqueIdentifierValue,
  isReservedIdentifierAttributeKey,
  reservesModelOrToolName,
  reservesSpanType,
  reservesTraceAddress,
} from "./identifierHoldout.ts";
export {
  compilePolicyPiiExceptions,
  compilePolicySecretPatterns,
  isIdentifierAttributeName,
  nativePiiEntitiesForPolicy,
  needsStrictAnalysis,
  redactAttributeInTurns,
  redactAttributeNative,
  type RedactionPolicy,
  redactStringInTurns,
  redactStringNative,
} from "./contentRedaction.ts";
