/**
 * Browser-safe public API for @langwatch/observability. Node context and
 * OpenTelemetry helpers deliberately live behind the `/context` and
 * `/tracing` subpaths, so importing the logger in client code never evaluates them.
 */

export {
  DEFAULT_SERVICE_NAME,
  INVALID_TRACE_ID,
  OTEL_ATTR,
  REQUEST_CAUSE_FIELD,
  TRACER_NAMES,
} from "./constants.ts";
export {
  type ErrorFacts,
  errorFacts,
  holdsForeignText,
  markForeignText,
  markOwnSentence,
  wordsOfPath,
} from "./ai-sdk-error.ts";
export { withholdWhere } from "./withheld-error.ts";
export type { JobContextMetadata, JobDataWithContext, RequestContext } from "./context/core.ts";
export {
  configureLogger,
  createLoggerFactory,
  type CreateLoggerOptions,
  consoleIgnoreFields,
  createLogger,
  type LoggerConfiguration,
  type LoggerFactory,
  type LoggerFormat,
  type Logger,
  NODE_LOG_SERIALIZERS,
  type ResolvedLoggerConfiguration,
} from "./logger.ts";
export {
  getLogLevelFromStatusCode,
  getStatusCodeFromError,
  hasAuthorizationToken,
  logHttpRequest,
  REQUEST_LOGGER_NAME,
  type RequestLogData,
} from "./request/requestLogging.ts";
export {
  type ClientAttribution,
  type ClientSource,
  classifyClient,
  type EndpointClass,
  endpointClassOf,
  type RequestAttribution,
} from "./request/trafficAttribution.ts";
export {
  MAX_VALIDATION_ISSUES,
  validationMeta,
  type SchemaPathDescriber,
  type ValidationIssueMeta,
  type ValidationMeta,
} from "./validation/validationMeta.ts";
export {
  processFailureLine,
  runScript,
  scriptFailureRecord,
  writeScriptWarning,
} from "./run-script.ts";
export { bootNodeExecutable, installBootGuard } from "./boot-guard.ts";
export { createWarnThrottle, type WarnThrottle } from "./warn-throttle.ts";
export {
  canonicalOtlpPath,
  OTLP_CORRECTED_PATH_HEADER,
  readCorrectedPath,
  stampCorrectedPath,
} from "./request/otlp-path.ts";
