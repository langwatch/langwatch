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
export { aadhaarValid, cpfValid, verhoeffValid } from "./nationalIds.ts";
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
  redactAttributeNative,
  type RedactionPolicy,
  redactStringNative,
} from "./contentRedaction.ts";
