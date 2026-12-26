/**
 * How a structured answer is asked for where a JSON response format is refused (ADR-236).
 * Spec: specs/model-provider-structured-generation.feature
 */
import { APICallError, RetryError } from "ai";

/** Whether the gateway refuses a JSON response format for the model: on Anthropic and Bedrock. */
export function refusesJsonFormat(model: string): boolean {
  return model.startsWith("anthropic/") || model.startsWith("bedrock/");
}

/** The message, and the body for a server whose error shape the SDK cannot read one from. */
function refusalTextOf(error: APICallError): string {
  return `${error.message}. ${error.responseBody ?? ""}`;
}

/** The provider's own error, out of the SDK's retry wrapper. */
function providerErrorOf(error: unknown): unknown {
  return RetryError.isInstance(error) ? error.lastError : error;
}

/** What a log may keep of a refusal: the error itself carries the prompt it was sent. */
export function refusalFactsOf(error: unknown): { errorName?: string; statusCode?: number } {
  const cause = providerErrorOf(error);
  if (!APICallError.isInstance(cause)) return {};
  return { errorName: cause.name, statusCode: cause.statusCode };
}

/** Whether the model takes no tools or no forced choice, read from the provider's words. */
export function refusesTheTool(error: unknown): boolean {
  const cause = providerErrorOf(error);
  if (!APICallError.isInstance(cause)) return false;
  return refusalTextOf(cause)
    .split(/(?<=[.!?])\s+/)
    .some((sentence) => /tool/i.test(sentence) && /\bnot support|n['’]t support/i.test(sentence));
}

const REASONING_START = "<think>";
const REASONING_END = "</think>";

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The object between the first and last brace of `text`. */
function objectIn(text: string): unknown {
  return parsed(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
}

/**
 * The object a model wrote, with any reasoning, prose or code fence around it left out; undefined
 * when there is none, which the caller's schema then refuses. A marker inside a value stays. An
 * object before the last marker, or in reasoning cut short, is the model thinking, not its answer.
 */
export function jsonInText(text: string): unknown {
  const startsInReasoning = text.slice(0, text.indexOf("{")).includes(REASONING_START);
  const wholeObject = startsInReasoning ? undefined : objectIn(text);
  const reasoningEnd = text.indexOf(REASONING_END);
  if (reasoningEnd === -1) return wholeObject;
  const lastEnd = text.lastIndexOf(REASONING_END);
  if (text.lastIndexOf("}") < lastEnd) return undefined;
  return (
    objectIn(text.slice(reasoningEnd + REASONING_END.length)) ??
    objectIn(text.slice(lastEnd + REASONING_END.length)) ??
    wholeObject
  );
}

/** The system turn with the schema written out, for a model asked in words only. */
export function systemWithSchemaOf({
  system,
  jsonSchema,
}: {
  system: string;
  jsonSchema: unknown;
}): string {
  return `${system}\n\nAnswer with one JSON object and nothing else. It must match this JSON schema:\n${JSON.stringify(jsonSchema)}`;
}
