import { type Attributes, type Span } from "@opentelemetry/api";

import { getDataCaptureMode } from "../config";
import { type DataCaptureMode } from "../features/data-capture/types";
import { validateDataCaptureMode } from "../features/data-capture/utils";
import { ATTR_LANGWATCH_INPUT, ATTR_LANGWATCH_OUTPUT } from "../semconv/attributes";
import { hasLangWatchOutput, processSpanInputOutput, serialiseSpanInputOutput } from "../span";

/** What `withActiveSpan` records on its own for one span. */
export interface AutoCapture {
  input: boolean;
  output: boolean;
}

const CAPTURE_BY_MODE: Record<DataCaptureMode, AutoCapture> = {
  none: { input: false, output: false },
  input: { input: true, output: false },
  output: { input: false, output: true },
  all: { input: true, output: true },
};

/**
 * The span's own `dataCapture` wins over the global one from `setupObservability`.
 * An input or output already given in the span's start attributes is never replaced.
 */
export function resolveAutoCapture({
  override,
  startAttributes,
}: {
  override: DataCaptureMode | undefined;
  startAttributes: Attributes | undefined;
}): AutoCapture {
  const mode = override && validateDataCaptureMode(override) ? override : getDataCaptureMode();
  const capture = CAPTURE_BY_MODE[mode];
  return {
    input: capture.input && startAttributes?.[ATTR_LANGWATCH_INPUT] === undefined,
    output: capture.output && startAttributes?.[ATTR_LANGWATCH_OUTPUT] === undefined,
  };
}

/** One argument is the input as it is; several become a list. No arguments, no input. */
export function recordAutoInput({ span, args }: { span: Span; args: readonly unknown[] }): void {
  if (args.length === 0 || !span.isRecording()) return;
  const input =
    args.length === 1
      ? serialiseSpanInputOutput(args[0])
      : serialiseSpanInputOutput(
          "list",
          args.map((arg) => processSpanInputOutput(arg)),
        );
  span.setAttribute(ATTR_LANGWATCH_INPUT, input);
}

/**
 * Records the callback's result, unless it is empty or the span already has an output: set
 * through a LangWatch span (any span implementation), or seen on an SDK span's attributes.
 */
export function recordAutoOutput({ span, result }: { span: Span; result: unknown }): void {
  if (result === undefined || result === null || !span.isRecording()) return;
  if (isConsumedLater(result) || hasLangWatchOutput(span)) return;
  if (recordedAttributes(span)?.[ATTR_LANGWATCH_OUTPUT] !== undefined) return;
  span.setAttribute(ATTR_LANGWATCH_OUTPUT, serialiseSpanInputOutput(result));
}

/** The attributes an SDK span has recorded so far; other span implementations expose none. */
function recordedAttributes(span: Span): Attributes | undefined {
  const attributes: unknown = "attributes" in span ? span.attributes : undefined;
  return typeof attributes === "object" && attributes !== null
    ? (attributes as Attributes)
    : undefined;
}

/** An iterator, a stream or a fetch Response serialises to "{}": its values come later. */
function isConsumedLater(result: unknown): boolean {
  try {
    if (typeof result !== "object" || result === null || Array.isArray(result)) return false;
    if (typeof Response !== "undefined" && result instanceof Response) return true;
    const value = result as Record<PropertyKey, unknown>;
    const callable = (key: PropertyKey) => typeof value[key] === "function";
    return (
      callable(Symbol.asyncIterator) ||
      (callable("next") && callable(Symbol.iterator)) ||
      callable("getReader")
    );
  } catch {
    return false; // a shape that throws when read is left to the serialiser's fallback
  }
}
