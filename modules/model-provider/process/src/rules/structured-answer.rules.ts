/**
 * How a structured answer is asked for when the forced tool call is refused (ADR-236).
 * Spec: specs/model-provider-structured-generation.feature
 */
import { APICallError, RetryError } from "ai";

/** Names a tool, a tool choice or function calling, in any provider's spelling. */
const NAMES_TOOLS = /\btools?\b|\btool[\s_-]?(?:choice|call|use|config)|\bfunction[\s_-]?call/i;
/** Says the thing named is not on offer, or only with another setting. */
const REFUSES =
  /\bnot (?:\w+ )?(?:support|enabled|allowed|available|permitted)|n['’]t (?:\w+ )?support|\bunsupported\b|\bno endpoints\b|\brequires?\b|\bonly\b|\bconflicts?\b/i;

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

/**
 * Whether the provider refused the call because the model cannot take tools or a forced choice.
 * Read from its words: servers share neither a status nor a code for it.
 */
export function refusesForcedTool(error: unknown): boolean {
  const cause = providerErrorOf(error);
  if (!APICallError.isInstance(cause)) return false;
  return refusalTextOf(cause)
    .split(/(?<=[.!?])\s+/)
    .some((sentence) => NAMES_TOOLS.test(sentence) && REFUSES.test(sentence));
}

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
 * when there is none, which the caller's schema then refuses. A marker inside a value stays, and an
 * object that ends before the marker is the model thinking, never its answer.
 */
export function jsonInText(text: string): unknown {
  const reasoningEnd = text.indexOf(REASONING_END);
  if (reasoningEnd === -1) return objectIn(text);
  return (
    objectIn(text.slice(reasoningEnd + REASONING_END.length)) ??
    objectIn(text.slice(text.lastIndexOf(REASONING_END) + REASONING_END.length)) ??
    (text.lastIndexOf("}") > reasoningEnd ? objectIn(text) : undefined)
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
