import {
  type Span,
  type SpanOptions,
  type Context,
  type Exception,
  SpanStatusCode,
  type Tracer,
  type TracerProvider,
  trace,
} from "@opentelemetry/api";

import { getObservabilitySdkConfig } from "../config";
import { emitEvaluationEvent, type AddEvaluationParams } from "../evaluation";
import { type DataCaptureMode } from "../features/data-capture/types";
import { validateDataCaptureMode } from "../features/data-capture/utils";
import { createLangWatchSpan, type LangWatchSpan, type LangWatchSpanOptions } from "../span";
import {
  recordAutoInput,
  recordAutoOutput,
  resolveAutoCapture,
  type AutoCapture,
} from "./auto-capture";
import { type LangWatchTracer } from "./types";

/**
 * @param name - Tracer name (service or library)
 * @param version - Optional version identifier
 * @returns A LangWatch tracer with enhanced functionality
 */
export function getLangWatchTracer(name: string, version?: string): LangWatchTracer {
  return getLangWatchTracerFromProvider(globalTracerProvider, name, version);
}

/**
 * Reads the global provider on every span, not once: api 1.10 ships separate CommonJS and ESM
 * builds, and a tracer taken from one build before the other registers a provider stays a no-op.
 */
const globalTracerProvider: TracerProvider = {
  getTracer: (name, version, options) => new GlobalTracer(name, version, options),
};

class GlobalTracer implements Tracer {
  constructor(
    private readonly name: string,
    private readonly version?: string,
    private readonly options?: Parameters<TracerProvider["getTracer"]>[2],
  ) {}

  private current(): Tracer {
    return trace.getTracerProvider().getTracer(this.name, this.version, this.options);
  }

  startSpan(name: string, options?: SpanOptions, context?: Context): Span {
    return this.current().startSpan(name, options, context);
  }

  startActiveSpan<F extends (span: Span) => unknown>(name: string, fn: F): ReturnType<F>;
  startActiveSpan<F extends (span: Span) => unknown>(
    name: string,
    options: SpanOptions,
    fn: F,
  ): ReturnType<F>;
  startActiveSpan<F extends (span: Span) => unknown>(
    name: string,
    options: SpanOptions,
    context: Context,
    fn: F,
  ): ReturnType<F>;
  startActiveSpan<F extends (span: Span) => unknown>(
    name: string,
    optionsOrFn: SpanOptions | F,
    contextOrFn?: Context | F,
    fn?: F,
  ): ReturnType<F> {
    const tracer = this.current();
    if (typeof optionsOrFn === "function") return tracer.startActiveSpan(name, optionsOrFn);
    if (typeof contextOrFn === "function") {
      return tracer.startActiveSpan(name, optionsOrFn, contextOrFn);
    }
    if (contextOrFn && fn) return tracer.startActiveSpan(name, optionsOrFn, contextOrFn, fn);
    throw new Error("Expected a span callback as the last argument");
  }
}

/**
 * @param tracerProvider - The OpenTelemetry tracer provider to use
 * @param name - Tracer name (service or library)
 * @param version - Optional version identifier
 * @returns A LangWatch tracer with enhanced functionality
 */
export function getLangWatchTracerFromProvider(
  tracerProvider: TracerProvider,
  name: string,
  version?: string,
): LangWatchTracer {
  const tracer = tracerProvider.getTracer(name, version);

  const handler: ProxyHandler<LangWatchTracer> = {
    get(target, prop) {
      switch (prop) {
        case "startActiveSpan":
          return startActiveSpanOf(target);

        case "withActiveSpan":
          return withActiveSpanOf(target);

        case "startSpan":
          return (name: string, options?: SpanOptions, context?: Context) =>
            createLangWatchSpan(target.startSpan(name, withDefaultOrigin(options), context));

        case "addEvaluation":
          return (params: AddEvaluationParams) => {
            const activeSpan = trace.getActiveSpan();
            if (!activeSpan) return;
            emitEvaluationEvent(activeSpan, params);
          };

        default: {
          const value = Reflect.get(target, prop);

          return typeof value === "function" ? value.bind(target) : value;
        }
      }
    },
  };

  return new Proxy(tracer, handler) as LangWatchTracer;
}

type SpanCallback = (span: LangWatchSpan, ...args: unknown[]) => unknown;

interface SpanCall {
  name: string;
  options?: LangWatchSpanOptions;
  context?: Context;
  fn: SpanCallback;
  /** Arguments given after the callback, passed on to it. */
  args: unknown[];
}

/**
 * Normalizes the overloads of a span method, read left to right: (name, fn, ...args),
 * (name, options, fn, ...args) or (name, options, context, fn, ...args). Throws if no
 * callback is found.
 */
function normalizeSpanArgs(call: readonly unknown[]): SpanCall {
  const [name, second, third, fourth] = call;
  if (typeof name === "string") {
    if (isSpanCallback(second) && call.length === 3 && isLegacyTrailingOptions(third)) {
      warnLegacyTrailingOptionsOnce();
      return { name, fn: second, options: third, args: [] };
    }
    if (isSpanCallback(second)) return { name, fn: second, args: call.slice(2) };
    if (isSpanCallback(third)) {
      return { name, options: asSpanOptions(second), fn: third, args: call.slice(3) };
    }
    if (isSpanCallback(fourth)) {
      return {
        name,
        options: asSpanOptions(second),
        context: third as Context,
        fn: fourth,
        args: call.slice(4),
      };
    }
  }

  throw new Error("Expected a span callback as the last argument");
}

/**
 * `{ dataCapture }` after the callback: the form the 3.1 docs showed, which 3.1 ignored. It
 * still means options, so a caller who asked for no capture never gets it as input instead.
 */
function isLegacyTrailingOptions(value: unknown): value is LangWatchSpanOptions {
  if (typeof value !== "object" || value === null) return false;
  try {
    if (Object.getPrototypeOf(value) !== Object.prototype) return false;
    const keys = Object.keys(value);
    return keys.length === 1 && keys[0] === "dataCapture" && isDataCaptureMode(value);
  } catch {
    return false; // a shape that throws when read is an argument, never options
  }
}

function isDataCaptureMode(value: object): boolean {
  const mode: unknown = "dataCapture" in value ? value.dataCapture : undefined;
  return typeof mode === "string" && validateDataCaptureMode(mode as DataCaptureMode);
}

let legacyTrailingOptionsWarned = false;

function warnLegacyTrailingOptionsOnce(): void {
  if (legacyTrailingOptionsWarned) return;
  legacyTrailingOptionsWarned = true;
  getObservabilitySdkConfig({ throwOnUninitialized: false }).logger.warn(
    "[LangWatch] withActiveSpan(name, fn, { dataCapture }) is read as options; " +
      "write withActiveSpan(name, { dataCapture }, fn) instead.",
  );
}

function isSpanCallback(value: unknown): value is SpanCallback {
  return typeof value === "function";
}

function asSpanOptions(value: unknown): LangWatchSpanOptions | undefined {
  return typeof value === "object" && value !== null ? (value as LangWatchSpanOptions) : undefined;
}

/**
 * Injects `langwatch.origin = "application"` into span options unless the
 * caller already set one -- so experiments (`"evaluation"`) aren't overridden.
 * Drops `dataCapture`, which is LangWatch's and not an OpenTelemetry span option.
 */
function withDefaultOrigin(options?: LangWatchSpanOptions): SpanOptions {
  const { dataCapture: _dataCapture, ...spanOptions } = options ?? {};
  if (spanOptions.attributes?.["langwatch.origin"]) return spanOptions;

  return {
    ...spanOptions,
    attributes: {
      ...spanOptions.attributes,
      "langwatch.origin": "application",
    },
  };
}

/** `startActiveSpan` with the callback handed a LangWatch span. */
function startActiveSpanOf(target: LangWatchTracer) {
  return (...call: unknown[]) => {
    const spanCall = normalizeSpanArgs(call);
    const options = withDefaultOrigin(spanCall.options);

    const wrappedFn = (span: Span, ...cbArgs: unknown[]) =>
      spanCall.fn(createLangWatchSpan(span), ...cbArgs);

    if (spanCall.context !== void 0)
      return target.startActiveSpan(spanCall.name, options, spanCall.context, wrappedFn);

    return target.startActiveSpan(spanCall.name, options, wrappedFn);
  };
}

/** `withActiveSpan` through the target's own `startActiveSpan`, to avoid double-wrapping. */
function withActiveSpanOf(target: LangWatchTracer) {
  return (...call: unknown[]) => {
    const spanCall = normalizeSpanArgs(call);
    const optionsWithOrigin = withDefaultOrigin(spanCall.options);
    const capture = resolveAutoCapture({
      override: spanCall.options?.dataCapture,
      startAttributes: spanCall.options?.attributes,
    });

    const cb = (span: Span) =>
      runInLangWatchSpan({ span, fn: spanCall.fn, args: spanCall.args, capture });

    // Call target.startActiveSpan to avoid double-wrapping
    if (spanCall.context !== void 0)
      return target.startActiveSpan(spanCall.name, optionsWithOrigin, spanCall.context, cb);

    return target.startActiveSpan(spanCall.name, optionsWithOrigin, cb);
  };
}

/**
 * Runs `fn` in a LangWatch span, sync or async: records its arguments and result as
 * the span's input and output as `capture` allows, sets the status and ends the span.
 */
function runInLangWatchSpan({
  span,
  fn,
  args,
  capture,
}: {
  span: Span;
  fn: SpanCallback;
  args: unknown[];
  capture: AutoCapture;
}) {
  const wrappedSpan = createLangWatchSpan(span);
  const succeed = (result: unknown) => {
    if (capture.output) recordAutoOutput({ span, result });
    wrappedSpan.setStatus({ code: SpanStatusCode.OK });
  };

  try {
    if (capture.input) recordAutoInput({ span, args });
    const result = fn(wrappedSpan, ...args);

    // If result is a promise, handle it async
    if (isThenable(result)) {
      return result
        .then((result) => {
          succeed(result);
          return result;
        })
        .catch((err: unknown) => {
          markSpanFailed(wrappedSpan, err);
          throw err;
        })
        .finally(() => {
          wrappedSpan.end();
        });
    }

    // Sync result - end span and return
    succeed(result);
    wrappedSpan.end();
    return result;
  } catch (err) {
    markSpanFailed(wrappedSpan, err);
    wrappedSpan.end();
    throw err;
  }
}

function isThenable(value: unknown): value is Promise<unknown> {
  try {
    return (
      (typeof value === "object" || typeof value === "function") &&
      value !== null &&
      "then" in value &&
      typeof value.then === "function"
    );
  } catch {
    return false; // a result that throws when read (a revoked proxy) is returned as it is
  }
}

function isRecordableException(value: unknown): value is Exception {
  return (
    typeof value === "string" ||
    ((typeof value === "object" || typeof value === "function") && value !== null)
  );
}

function errorMessageOf(err: unknown): string {
  const message =
    (typeof err === "object" || typeof err === "function") && err !== null && "message" in err
      ? err.message
      : undefined;
  return typeof message === "string" ? message : String(err);
}

function markSpanFailed(span: LangWatchSpan, err: unknown): void {
  span.setStatus({ code: SpanStatusCode.ERROR, message: errorMessageOf(err) });
  if (isRecordableException(err)) span.recordException?.(err);
}
