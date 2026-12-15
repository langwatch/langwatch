import { type Context, type Tracer } from "@opentelemetry/api";

import type { AddEvaluationParams } from "../evaluation";
import type { LangWatchSpan, LangWatchSpanOptions } from "../span/types";

/**
 * Enhanced LangWatch tracer interface that extends OpenTelemetry's Tracer: returns
 * LangWatchSpan instances, and adds `withActiveSpan` for automatic span lifecycle
 * and error handling.
 */
export interface LangWatchTracer extends Tracer {
  /**
   * Starts a new LangWatchSpan without setting it as the active span.
   * @param name - The name of the span
   * @param options - Optional span configuration options
   * @param context - Optional context to use for extracting parent span information
   * @returns A new LangWatchSpan instance
   */
  startSpan(name: string, options?: LangWatchSpanOptions, context?: Context): LangWatchSpan;

  /**
   * Starts a new active LangWatchSpan and executes fn within its context. Unlike
   * `withActiveSpan`, the span is not ended automatically — call `span.end()` yourself.
   * @param name - The name of the span
   * @param fn - Function to execute with the active span
   * @returns The return value of the provided function
   */
  startActiveSpan<F extends (span: LangWatchSpan) => unknown>(name: string, fn: F): ReturnType<F>;

  /**
   * @param name - The name of the span
   * @param options - Span configuration options
   * @param fn - Function to execute with the active span
   * @returns The return value of the provided function
   */
  startActiveSpan<F extends (span: LangWatchSpan) => unknown>(
    name: string,
    options: LangWatchSpanOptions,
    fn: F,
  ): ReturnType<F>;

  /**
   * @param name - The name of the span
   * @param options - Span configuration options
   * @param context - Context to use for extracting parent span information
   * @param fn - Function to execute with the active span
   * @returns The return value of the provided function
   */
  startActiveSpan<F extends (span: LangWatchSpan) => unknown>(
    name: string,
    options: LangWatchSpanOptions,
    context: Context,
    fn: F,
  ): ReturnType<F>;

  /**
   * Runs `fn` in a span it ends and marks failed on error. Arguments after `fn` are passed to it
   * and recorded as the input, its result as the output, as `dataCapture` allows; input or
   * output set with `setInput()`/`setOutput()` always wins.
   * @param name - The name of the span
   * @param fn - Function to execute with the managed span (can be sync or async)
   * @returns The return value of the provided function
   */
  withActiveSpan<F extends (span: LangWatchSpan) => unknown>(name: string, fn: F): ReturnType<F>;

  /**
   * @param name - The name of the span
   * @param options - Span configuration options, including a per-span `dataCapture`
   * @param fn - Function to execute with the managed span (can be sync or async)
   * @returns The return value of the provided function
   */
  withActiveSpan<F extends (span: LangWatchSpan) => unknown>(
    name: string,
    options: LangWatchSpanOptions,
    fn: F,
  ): ReturnType<F>;

  /**
   * @param name - The name of the span
   * @param options - Span configuration options, including a per-span `dataCapture`
   * @param context - Context to use for extracting parent span information
   * @param fn - Function to execute with the managed span (can be sync or async)
   * @returns The return value of the provided function
   */
  withActiveSpan<F extends (span: LangWatchSpan) => unknown>(
    name: string,
    options: LangWatchSpanOptions,
    context: Context,
    fn: F,
  ): ReturnType<F>;

  /**
   * @param name - The name of the span
   * @param fn - Function to execute with the managed span and `args`
   * @param args - Passed to `fn` after the span and recorded as input. In a JavaScript call
   *   `(name, fn, { dataCapture })`, the 3.1 docs form, that object is read as span options
   * @returns The return value of the provided function
   */
  withActiveSpan<A extends unknown[], R>(
    name: string,
    fn: (span: LangWatchSpan, ...args: A) => R,
    ...args: A
  ): R;

  /**
   * @param name - The name of the span
   * @param options - Span configuration options, including a per-span `dataCapture`
   * @param fn - Function to execute with the managed span and `args`
   * @param args - Arguments passed to `fn` after the span, recorded as the span input
   * @returns The return value of the provided function
   */
  withActiveSpan<A extends unknown[], R>(
    name: string,
    options: LangWatchSpanOptions,
    fn: (span: LangWatchSpan, ...args: A) => R,
    ...args: A
  ): R;

  /**
   * @param name - The name of the span
   * @param options - Span configuration options, including a per-span `dataCapture`
   * @param context - Context to use for extracting parent span information
   * @param fn - Function to execute with the managed span and `args`
   * @param args - Arguments passed to `fn` after the span, recorded as the span input
   * @returns The return value of the provided function
   */
  withActiveSpan<A extends unknown[], R>(
    name: string,
    options: LangWatchSpanOptions,
    context: Context,
    fn: (span: LangWatchSpan, ...args: A) => R,
    ...args: A
  ): R;

  /**
   * A no-op if no span is active.
   * @param params - Evaluation parameters; only `name` is required, see
   *   {@link AddEvaluationParams}. `status` defaults to `"processed"`.
   */
  addEvaluation(params: AddEvaluationParams): void;
}
