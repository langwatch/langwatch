/**
 * The OTLP wire vocabulary, shared by the three ingestion paths that read it — before this
 * package, log and metric were byte-identical copies of each other. What belongs here is the
 * WIRE FORMAT all three agree on, not what each path does with the result afterwards.
 */
export {
  bytesToHex,
  decodeBase64OpenTelemetryId,
  otlpAnyValueSchema,
  otlpKeyValueSchema,
  type OtlpAnyValue,
  type OtlpKeyValue,
} from "./any-value.ts";
export { normalizeOtlpAttributeMap, otlpScalarValue } from "./attribute-map.ts";
export { collectOtlpStringRefs, type OtlpStringRef, type OtlpTooDeepRef } from "./string-refs.ts";
export {
  OTLP_MAX_BODY_BYTES,
  otlpProtobufRoot,
  parseOtlpLogs,
  parseOtlpMetrics,
  parseOtlpTraces,
  readOtlpBody,
  decodeOtlpBody,
  type OtlpBodyLimit,
  type OtlpParseResult,
} from "./body.ts";
export {
  OtlpBodyTooLargeError,
  OtlpBodyUnreadableError,
  OtlpIngestSourceBillingUnavailableError,
  OtlpUnsupportedEncodingError,
} from "./errors.ts";
export {
  applyReceiverProvenance,
  ingestDoorRefusalBody,
  ingestDoorRefusalStatus,
  isIngestDoorRefusal,
  isUnknownCredentialRefusal,
  logCorrectedOtlpPath,
  recordIngestDoorRefusal,
  resetIngestDoorRefusalLog,
  withClientFaultSpan,
  otlpBodyForensics,
  OTLP_REFUSED_MEDIA_TYPES,
  otlpDoorFailureAnswer,
  type OtlpDoorAnswer,
  type OtlpDoorRefusal,
  type OtlpDoorRequest,
  type OtlpSignal,
  otlpSourcePolicySchema,
  type OtlpSourcePolicy,
  otlpIngestCredentialSchema,
  type OtlpIngestCredential,
  type OtlpIngestCredentialInput,
  type OtlpIngestCredentialSchema,
  type OtlpIngestProject,
} from "./door.ts";
export {
  OTLP_CORRECTED_PATH_HEADER,
  readCorrectedPath,
  stampCorrectedPath,
} from "./path-canonicalisation.ts";

export {
  applyOtlpReceiverPolicy,
  otlpReceiverPolicySchema,
  type OtlpReceiverPolicy,
  type OtlpReceiverRequest,
} from "./receiver-policy.ts";
