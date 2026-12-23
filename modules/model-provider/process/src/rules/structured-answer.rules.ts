/**
 * How a structured answer is asked for when the forced tool call is refused (ADR-236).
 * Spec: specs/model-provider-structured-generation.feature
 */
import { APICallError, RetryError } from "ai";

/** Names a tool, a tool choice or function calling, in any provider's spelling. */
const NAMES_TOOLS = /\btools?\b|\btool[\s_-]?(?:choice|call|use|config)|\bfunction[\s_-]?call/i;
/** Says the thing named is not on offer, or only with another setting. */
const REFUSES =
  /\bnot (?:\w+ )?(?:support|enabled|allowed|available|permitted)|n['’]t (?:\w+ )?support|\bunsupported\b|\bno endpoints\b|\brequires?\b|\bonly\b/i;

/** The message, and the body for a server whose error shape the SDK cannot read one from. */
function refusalTextOf(error: APICallError): string {
  return `${error.message}. ${error.responseBody ?? ""}`;
}

/**
 * Whether the provider refused the call because the model cannot take tools or a forced choice.
 * Read from its words: servers share neither a status nor a code for it.
 */
export function refusesForcedTool(error: unknown): boolean {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (!APICallError.isInstance(cause)) return false;
  return refusalTextOf(cause)
    .split(/(?<=[.!?])\s+/)
    .some((sentence) => NAMES_TOOLS.test(sentence) && REFUSES.test(sentence));
}

/** The system turn with the schema written out: a JSON response format may not carry it. */
export function systemWithSchemaOf({
  system,
  jsonSchema,
}: {
  system: string;
  jsonSchema: unknown;
}): string {
  return `${system}\n\nAnswer with one JSON value and nothing else. It must match this JSON schema:\n${JSON.stringify(jsonSchema)}`;
}
