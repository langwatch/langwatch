import { nowInstant, Temporal } from "@langwatch/time";
import pino, {
  type DestinationStream,
  type LogFn,
  type LoggerOptions,
  type Logger as PinoLogger,
  type SerializedError,
} from "pino";

import {
  holdsForeignText,
  isErrorValue,
  readableFieldsOf,
  UNREADABLE_ERROR,
  withoutForeignText,
} from "./ai-sdk-error.ts";
import { DEFAULT_SERVICE_NAME, ERROR_SUMMARY, REQUEST_CAUSE_FIELD } from "./constants.ts";
import {
  resolveLoggerConfiguration,
  type LoggerConfiguration,
  type ResolvedLoggerConfiguration,
} from "./logger-config.ts";

export type {
  LoggerConfiguration,
  LoggerFormat,
  ResolvedLoggerConfiguration,
} from "./logger-config.ts";

type LogContextProvider = () => Record<string, string | null>;

const isNodeRuntime = typeof process !== "undefined" && typeof process.versions?.node === "string";

let logContextProvider: LogContextProvider | undefined;

/**
 * Registers the server context provider used by every logger mixin. Injected
 * rather than imported so this module stays safe to load in a browser.
 */
export function registerLogContextProvider(provider: LogContextProvider): void {
  logContextProvider = provider;
}

/**
 * The request and tenant context, with the fields that have no value left off:
 * a present field lets a `traceId != ""` filter work downstream, where a
 * stamped `null` string would match it by accident.
 */
function presentLogContext(): Record<string, string> {
  const context = logContextProvider?.();
  if (!context) return {};

  const present: Record<string, string> = {};
  for (const [field, value] of Object.entries(context)) {
    if (value !== null) present[field] = value;
  }
  return present;
}

/**
 * The JSON-safe form of one logged value: renders a `bigint` (which
 * `JSON.stringify` throws on) and a nested `Error` (whose message/stack are
 * non-enumerable, so it would otherwise serialise to `{}`).
 */
function jsonSafe(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Error) return pino.stdSerializers.err(value);
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((entry) => jsonSafe(entry, seen));
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) out[key] = jsonSafe(entry, seen);
  return out;
}

/** A request-log cause already cut to its bounded summary (`ERROR_SUMMARY`). */
function isErrorSummary(value: unknown): value is object {
  if (value === null || typeof value !== "object") return false;
  return (value as Record<symbol, unknown>)[ERROR_SUMMARY] === true;
}

/**
 * Custom Error serializer: keeps pino's message/stack/cause handling and walks
 * the error's own enumerable properties. A branded summary passes untouched,
 * since pino's err serializer would relabel it `type: "Object"`.
 */
const errorSerializer = (error: unknown): SerializedError | object => {
  if (!(error instanceof Error)) {
    return pino.stdSerializers.err(error as Error);
  }

  const base = pino.stdSerializers.err(error);
  const own = jsonSafe(Object.fromEntries(Object.entries(error)), new WeakSet()) as Record<
    string,
    unknown
  >;
  return redactCommandCredentials({ ...base, ...own });
};

/**
 * A serialiser that states an error whose text is not ours by its facts, writes any other as
 * `serialize` does, and never throws into the code that was logging.
 * @see specs/observability/ai-error-content.feature
 */
function factsOr(
  serialize: (error: unknown) => SerializedError | object,
): (error: unknown) => SerializedError | object {
  return (error) => {
    try {
      if (isErrorSummary(error)) return error;
      return holdsForeignText(error) ? (withoutForeignText(error) as object) : serialize(error);
    } catch {
      return UNREADABLE_ERROR;
    }
  };
}

/** Covers the fields no serialiser is registered for: lists, nested fields and other names. */
function serializeUnregisteredFields(record: Record<string, unknown>): Record<string, unknown> {
  const fields = readableFieldsOf(record);
  let isChanged = false;
  for (const [key, value] of Object.entries(fields)) {
    if (key in NODE_LOG_SERIALIZERS || !holdsForeignText(value)) continue;
    fields[key] = withoutForeignText(value);
    isChanged = true;
  }
  return isChanged ? fields : record;
}

/** pino copies an error's message into `msg` when a call has none, and formats `%s` with it. */
function withoutErrorText(args: Parameters<LogFn>): Parameters<LogFn> {
  const [given, message, ...rest]: unknown[] = args;
  if (typeof given !== "object" || given === null) {
    return args.map((arg) => (holdsForeignText(arg) ? withoutForeignText(arg) : arg)) as never;
  }
  // pino wraps an `Error` as `err`; a schema's refusal that is not one is wrapped here.
  const first = given instanceof Error || !isErrorValue(given) ? given : { err: given };
  const copied = first instanceof Error ? first : readableFieldsOf(first).err;
  const text = message === undefined && holdsForeignText(copied) ? "An error was logged" : message;
  const shown = rest.map((arg) => (holdsForeignText(arg) ? withoutForeignText(arg) : arg));
  const isUnchanged = first === given && text === message && rest.length === 0;
  return (isUnchanged ? args : [first, text, ...shown]) as never;
}

/** Redis commands whose arguments carry a password. */
const CREDENTIAL_COMMANDS = new Set(["auth", "hello"]);

/**
 * The password among a command's arguments: the last one of `AUTH [user] pass`,
 * the one after the username in `HELLO protover AUTH user pass`. A username is
 * not a secret, and masking `default` would blank unrelated text.
 */
function credentialValues(name: string, args: unknown): string[] {
  if (!Array.isArray(args)) return [];
  let password: unknown;
  if (name === "auth") {
    password = args[args.length - 1];
  } else {
    const at = args.findIndex((a) => typeof a === "string" && a.toLowerCase() === "auth");
    password = at < 0 ? undefined : args[at + 2];
  }
  return typeof password === "string" && password.length > 0 ? [password] : [];
}

/**
 * A server that does not know the command echoes its first arguments, cut at
 * about 128 bytes, so an exact match can miss the password. The list goes.
 */
const ECHOED_ARGUMENTS = /(with args beginning with:)[^\n]*/g;

/** Replaces the password, and any echoed argument list, in a text. */
function maskValues(text: unknown, values: string[]): unknown {
  if (typeof text !== "string") return text;
  const masked = values.reduce((out, value) => out.split(value).join("[redacted]"), text);
  return masked.replace(ECHOED_ARGUMENTS, "$1 [redacted]");
}

/**
 * ioredis attaches the failed command to a reply error as `command`, so a
 * failed AUTH carries the password in `args` (and maybe the message). Returns
 * the serialized error with those values replaced; others pass unchanged.
 */
export function redactCommandCredentials<T extends object>(serialized: T): T {
  const command = (serialized as { command?: unknown }).command;
  if (!command || typeof command !== "object") return serialized;
  const { name, args } = command as { name?: unknown; args?: unknown };
  if (typeof name !== "string" || !CREDENTIAL_COMMANDS.has(name.toLowerCase())) {
    return serialized;
  }
  const values = credentialValues(name.toLowerCase(), args);
  const { message, stack } = serialized as { message?: unknown; stack?: unknown };
  return {
    ...serialized,
    message: maskValues(message, values),
    stack: maskValues(stack, values),
    command: {
      ...command,
      args: Array.isArray(args) ? args.map(() => "[redacted]") : "[redacted]",
    },
  };
}

/**
 * Every key a cause may be logged under (`reason` for unhandled rejections):
 * pino matches serializers by exact property name, and an unregistered key
 * serialises an `Error` to `{}` (no message, no stack).
 */
export const NODE_LOG_SERIALIZERS = {
  err: factsOr((error) => pino.stdSerializers.err(error as Error)),
  error: factsOr(errorSerializer),
  [REQUEST_CAUSE_FIELD]: factsOr(errorSerializer),
  reason: factsOr(errorSerializer),
} as const;

export interface CreateLoggerOptions {
  /**
   * Disable automatic context injection (traceId, spanId, organizationId,
   * projectId, and userId). This option has no effect in the browser.
   */
  disableContext?: boolean;
}

/**
 * Creates a Pino logger, cached per (name, disableContext) pair: a fresh
 * `pino()` per call measured at 2.3% of production wall time. Safe to share
 * since per-request fields arrive fresh on every call via the mixin.
 */
export interface LoggerFactory {
  createLogger(name: string, options?: CreateLoggerOptions): PinoLogger;
  reset(): void;
}

let activeLoggerConfiguration = resolveLoggerConfiguration();
let loggerFactory = createLoggerFactory();

/**
 * Installs process logger configuration before composition imports modules that
 * create loggers. Repeating the same semantic configuration is a no-op, so a
 * second boot hook cannot replace cached loggers or create another transport.
 */
export function configureLogger(configuration: LoggerConfiguration): void {
  const resolved = resolveLoggerConfiguration(configuration);
  if (sameLoggerConfiguration(activeLoggerConfiguration, resolved)) return;

  activeLoggerConfiguration = resolved;
  loggerFactory = createLoggerFactory(configuration);
}

/** Creates an isolated logger factory for one configured process or test. */
export function createLoggerFactory(configuration: LoggerConfiguration = {}): LoggerFactory {
  const resolved = resolveLoggerConfiguration(configuration);
  const loggerCache = new Map<string, PinoLogger>();
  const getSharedTransport = sharedTransportOf(resolved);

  const create = (name: string, options?: CreateLoggerOptions): PinoLogger => {
    const key = options?.disableContext ? `-${name}` : `+${name}`;
    const cached = loggerCache.get(key);
    if (cached) return cached;

    const logger = isNodeRuntime
      ? createNodeLogger({ name, options, configuration: resolved, getSharedTransport })
      : createBrowserLogger(
          name,
          configuration.level ?? (resolved.environment === "test" ? "error" : "info"),
        );
    loggerCache.set(key, logger);
    return logger;
  };

  return { createLogger: create, reset: () => loggerCache.clear() };
}

/** The one pino transport a factory's loggers share, built on first use; none under test. */
function sharedTransportOf(
  resolved: ReturnType<typeof resolveLoggerConfiguration>,
): () => DestinationStream | null {
  let sharedTransport: DestinationStream | null = null;
  let isTransportInitialized = false;

  return () => {
    if (!isNodeRuntime || isTransportInitialized) return sharedTransport;
    isTransportInitialized = true;
    if (resolved.environment === "test") return null;

    try {
      sharedTransport = buildTransport(resolved);
    } catch (error) {
      console.error("Failed to create pino transport, falling back to stdout:", error);
      sharedTransport = null;
    }
    return sharedTransport;
  };
}

/** Drops the memoised loggers; only tests need this, between cases. */
export function resetLoggerCache(): void {
  loggerFactory.reset();
}

export function createLogger(name: string, options?: CreateLoggerOptions): PinoLogger {
  return loggerFactory.createLogger(name, options);
}

function createBrowserLogger(name: string, level: string): PinoLogger {
  return pino({
    name,
    level,
    timestamp: pino.stdTimeFunctions.isoTime,
    // Both keys, same serializer. pino matches serializers by exact property
    // name, so a cause moved to REQUEST_CAUSE_FIELD and not registered here is
    // emitted as a bare Error - which serialises to `{}`, losing the message
    // and stack that are the whole reason it was logged.
    serializers: {
      error: pino.stdSerializers.err,
      [REQUEST_CAUSE_FIELD]: pino.stdSerializers.err,
    },
    formatters: {
      bindings: (bindings) => bindings,
      level: (label) => ({ level: label }),
    },
    browser: { asObject: true },
  });
}

/** Adds the configured build identity only when the process supplied one. */
export function serviceVersionField(
  configuration: Pick<ResolvedLoggerConfiguration, "serviceVersion">,
): Record<string, string> {
  return configuration.serviceVersion ? { "service.version": configuration.serviceVersion } : {};
}

function createNodeLogger({
  name,
  options,
  configuration,
  getSharedTransport,
}: {
  name: string;
  options: CreateLoggerOptions | undefined;
  configuration: ResolvedLoggerConfiguration;
  getSharedTransport: () => DestinationStream | null;
}): PinoLogger {
  const pinoOptions: LoggerOptions = {
    name,
    level: configuration.level,
    timestamp: pino.stdTimeFunctions.isoTime,
    serializers: NODE_LOG_SERIALIZERS,
    formatters: {
      // Adds process identity (distinct from `name`, the per-module label):
      // fluent-bit promotes this to the Loki `service_name` label, so prod
      // logs stay filterable by service. Set here rather than via `base` so
      // this module stays free of a node:os import (must remain browser-safe).
      bindings: (bindings) => ({
        ...bindings,
        service: configuration.serviceName,
        // Which build produced the line: stdout logs bypass the OTel resource
        // (measured 2026-08-07, `service_version` appeared on no fleet
        // record), so this injects the same semantic value directly instead.
        ...serviceVersionField(configuration),
      }),
      // Lowercase, matching the Go services and Loki's own `detected_level`
      // (dev/docs/best_practices/dev-log-format.md). This is the wire value:
      // a LogQL filter written against the old `WARN`/`ERROR` needs widening.
      level: (label) => ({ level: label }),
      log: serializeUnregisteredFields,
    },
    hooks: {
      logMethod(args, method) {
        method.apply(this, withoutErrorText(args));
      },
    },
    mixin: options?.disableContext ? undefined : () => presentLogContext(),
  };
  // The last line of defence, not the first: a classified secret is meant to
  // stop at the composition root, and this masks the field by name for the
  // one that reaches a record anyway.
  if (configuration.redactPaths.length > 0) {
    pinoOptions.redact = { paths: [...configuration.redactPaths], censor: "[redacted]" };
  }

  const transport = getSharedTransport();
  return transport ? pino(pinoOptions, transport) : pino(pinoOptions, process.stdout);
}

function buildTransport(configuration: ResolvedLoggerConfiguration): DestinationStream {
  const consoleTarget = buildConsoleTransport({
    usePretty: configuration.format === "pretty",
    level: configuration.consoleLevel,
    isOtelExportEnabled: configuration.otelExportEnabled,
  });
  const consoleStream = transportOrStdout({ target: consoleTarget, fallback: process.stdout });
  // One worker per target, filtered here: pino's in-worker filter compares each
  // threshold with the record's `level`, a string under our label formatter, so it
  // never filters (one target, WEB-9106) or drops every line (two).
  if (!configuration.otelExportEnabled) {
    return pino.multistream([{ level: consoleTarget.level, stream: consoleStream }]);
  }
  const otel = buildOtelTransport(configuration);
  return pino.multistream([
    { level: consoleTarget.level, stream: consoleStream },
    {
      level: otel.level,
      stream: transportOrStdout({ target: otel, fallback: null, encode: epochMillisTime }),
    },
  ]);
}

const ISO_TIME = /"time":"([^"]+)"/;

/**
 * The OTel SDK throws on our ISO `time` string, silently ending the transport
 * worker (WEB-703), so its lines carry epoch milliseconds. Pino writes `time`
 * before any caller field, so the first match is pino's own.
 */
function epochMillisTime(line: string): string {
  return line.replace(ISO_TIME, (field, iso: string) => {
    try {
      return `"time":${Temporal.Instant.from(iso).epochMilliseconds}`;
    } catch {
      return field;
    }
  });
}

const TRANSPORT_RETRY_MS = 30_000;

/**
 * One target's worker; on failure one stderr line, then lines go to `fallback`.
 * After 30s the next line tries a fresh worker, with no second warning. `emit`
 * carries pino's config message, which the OTel target waits for.
 * @see specs/observability/logger-transport-resilience.feature
 */
function transportOrStdout({
  target,
  fallback,
  encode = (line) => line,
}: {
  target: pino.TransportTargetOptions;
  fallback: DestinationStream | null;
  encode?: (line: string) => string;
}): DestinationStream & { emit(event: string, ...args: unknown[]): boolean } {
  let warned = false;
  let failedAt: number | undefined;
  let transport = start();

  function start() {
    const next = pino.transport({ targets: [target] });
    next.on("error", (error: unknown) => {
      failedAt = nowInstant().epochMilliseconds;
      if (warned) return;
      warned = true;
      const lines = fallback ? "writing its lines to stdout" : "dropping its lines";
      console.error(`pino transport ${target.target} failed, ${lines}:`, error);
    });
    return next;
  }

  function retryIfDue() {
    if (failedAt === undefined || nowInstant().epochMilliseconds - failedAt < TRANSPORT_RETRY_MS)
      return;
    failedAt = undefined;
    try {
      transport = start();
    } catch {
      failedAt = nowInstant().epochMilliseconds;
    }
  }

  return {
    write: (line) => {
      retryIfDue();
      if (failedAt !== undefined) return fallback?.write(line);
      try {
        return transport.write(encode(line));
      } catch {
        failedAt = nowInstant().epochMilliseconds;
        return fallback?.write(line);
      }
    },
    emit: (event, ...args) => transport.emit(event, ...args),
  };
}

// `service` is constant for the process and only exists so fluent-bit can
// promote it to a Loki label — it is pure noise on a local console line.
const BASE_CONSOLE_IGNORE = "pid,hostname,service";
const HEAVY_CONTEXT_FIELDS = ["organizationId", "projectId", "userId"];

/**
 * Selects fields hidden from the pretty console. When OTel export is enabled,
 * business context remains available in Grafana while trace/span IDs stay on
 * the compact console line for correlation.
 */
export function consoleIgnoreFields(isOtelExportEnabled: boolean): string {
  return isOtelExportEnabled
    ? [BASE_CONSOLE_IGNORE, ...HEAVY_CONTEXT_FIELDS].join(",")
    : BASE_CONSOLE_IGNORE;
}

/**
 * Pretty-console options for a `pnpm dev` line: no date or process identity
 * (concurrently prefixes the lane). Must survive `structuredClone` — no
 * formatter functions, since options cross a worker-thread boundary.
 */
export function prettyConsoleOptions({
  level,
  isOtelExportEnabled,
}: {
  level: string;
  isOtelExportEnabled: boolean;
}): Record<string, unknown> {
  return {
    colorize: true,
    singleLine: true,
    ignore: consoleIgnoreFields(isOtelExportEnabled),
    minimumLevel: level,
    translateTime: "SYS:HH:MM:ss.l",
  };
}

function buildConsoleTransport({
  usePretty,
  level,
  isOtelExportEnabled,
}: {
  usePretty: boolean;
  level: string;
  isOtelExportEnabled: boolean;
}): pino.TransportTargetOptions {
  if (usePretty) {
    return {
      target: "pino-pretty",
      options: prettyConsoleOptions({ level, isOtelExportEnabled }),
      level,
    };
  }

  return {
    target: "pino/file",
    options: { destination: 1 },
    level,
  };
}

function buildOtelTransport(
  configuration: ResolvedLoggerConfiguration,
): pino.TransportTargetOptions {
  return {
    target: "pino-opentelemetry-transport",
    options: {
      // Kept fixed for the existing OTel log pipeline. `service.name` below is
      // the configured process identity; changing loggerName would create a
      // second OTel instrumentation scope without an ADR.
      loggerName: DEFAULT_SERVICE_NAME,
      serviceVersion: configuration.otelTransportServiceVersion,
      resourceAttributes: {
        "service.name": configuration.serviceName,
        "deployment.environment.name": configuration.deploymentEnvironment,
      },
    },
    level: configuration.otelLevel,
  };
}

function sameLoggerConfiguration(
  left: ResolvedLoggerConfiguration,
  right: ResolvedLoggerConfiguration,
): boolean {
  const leftValues = loggerConfigurationValues(left);
  const rightValues = loggerConfigurationValues(right);
  return leftValues.every((value, index) => value === rightValues[index]);
}

function loggerConfigurationValues(
  configuration: ResolvedLoggerConfiguration,
): readonly (string | boolean | undefined)[] {
  return [
    configuration.environment,
    configuration.format,
    configuration.level,
    configuration.otelExportEnabled,
    configuration.consoleLevel,
    configuration.otelLevel,
    configuration.serviceName,
    configuration.serviceVersion,
    configuration.deploymentEnvironment,
    configuration.otelTransportServiceVersion,
    configuration.redactPaths.join(","),
  ];
}

export type Logger = PinoLogger;
