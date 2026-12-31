export const MASKED_KEY_PLACEHOLDER = "HAS_KEY••••••••••••••••••••••••";

export const PUBLIC_CREDENTIAL_FIELDS: ReadonlySet<string> = new Set([
  "ANTHROPIC_BASE_URL",
  "AWS_REGION_NAME",
  "AZURE_API_GATEWAY_BASE_URL",
  "AZURE_API_GATEWAY_VERSION",
  "AZURE_CONTENT_SAFETY_ENDPOINT",
  "AZURE_DECISION_1_DEPLOYMENT",
  "AZURE_OPENAI_API_VERSION",
  "AZURE_OPENAI_DECISIONS_DEPLOYMENT",
  "AZURE_OPENAI_ENDPOINT",
  "CUSTOM_BASE_URL",
  "ELEVENLABS_BASE_URL",
  "GEMINI_LOCATION",
  "GEMINI_PROJECT",
  "GOOGLE_AGENT_PLATFORM_LOCATION",
  "GOOGLE_AGENT_PLATFORM_PROJECT",
  "MANAGED",
  "MISTRAL_BASE_URL",
  "OPENAI_BASE_URL",
  "TWILIO_ACCOUNT_SID",
  "TWILIO_FROM_NUMBER",
  "VERTEXAI_LOCATION",
  "VERTEXAI_PROJECT",
]);

export function isSecretCredentialField(key: string): boolean {
  return !PUBLIC_CREDENTIAL_FIELDS.has(key);
}

/** The format of a Google Cloud location: us-central1, global, eu. */
export function isGoogleLocation(value: string): boolean {
  return /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value);
}

/** The format of a Google Cloud project id, domain-scoped ones included, or a project number. */
export function isGoogleProject(value: string): boolean {
  return /^[a-z0-9](?:[a-z0-9.:-]*[a-z0-9])?$/i.test(value);
}

/**
 * Credentials whose exact bytes are the contract, exempt from the read-time
 * whitespace trim: each is cryptographic key material (an HMAC/SigV4 signing
 * key), where one changed byte changes every signature computed from it.
 */
export const EXACT_CREDENTIAL_FIELDS: ReadonlySet<string> = new Set([
  "AWS_SECRET_ACCESS_KEY",
  "ELEVENLABS_WEBHOOK_SECRET",
]);

/**
 * The credential field names a provider definition declares, read through refinements and
 * wrappers, or affected providers silently render an empty credential form.
 */
export function getSchemaShape(schema: unknown, depth = 0): Record<string, unknown> {
  // Wrappers nest — `.optional().nullable()` is two of them — so this recurses,
  // and the bound is what keeps a self-referential wrapper from spinning.
  if (depth > 8 || typeof schema !== "object" || schema === null) return {};

  // Only public accessors: `.shape` on an object (zod 4 keeps it through `.superRefine`),
  // `.unwrap()` on either major's wrappers, `.innerType()` on zod 3's refinements.
  const shape: unknown = "shape" in schema ? schema.shape : undefined;
  if (typeof shape === "object" && shape !== null) return { ...shape };
  const unwrap: unknown = "unwrap" in schema ? schema.unwrap : undefined;
  if (typeof unwrap === "function") return getSchemaShape(unwrap.call(schema), depth + 1);
  const innerType: unknown = "innerType" in schema ? schema.innerType : undefined;
  if (typeof innerType === "function") return getSchemaShape(innerType.call(schema), depth + 1);
  return {};
}

/** The header an Azure API gateway reads its key from, as the settings drawer saves it. */
const API_KEY_HEADER = "api-key";

type SavedHeader = { key: string; value: string };

function savedHeaders(extraHeaders: unknown): SavedHeader[] {
  if (!Array.isArray(extraHeaders)) return [];
  return (extraHeaders as unknown[]).filter(
    (header): header is SavedHeader =>
      typeof header === "object" &&
      header !== null &&
      typeof (header as { key?: unknown }).key === "string" &&
      typeof (header as { value?: unknown }).value === "string",
  );
}

const isApiKeyHeader = ({ key }: SavedHeader) => key.trim().toLowerCase() === API_KEY_HEADER;

/** The headers a row sends: one `api-key` header in any letter case, the last one saved. */
export function headersToSend(extraHeaders: unknown): Record<string, string> {
  const headers = savedHeaders(extraHeaders);
  const apiKey = headers.findLast(isApiKeyHeader);
  return Object.fromEntries(
    headers
      .filter((header) => !isApiKeyHeader(header) || header === apiKey)
      .map(({ key, value }) => [key, value]),
  );
}

/** The value of the `api-key` header a row sends, trimmed; empty when it sends none. */
export function apiKeyHeaderValue(extraHeaders: unknown): string {
  return savedHeaders(extraHeaders).findLast(isApiKeyHeader)?.value.trim() ?? "";
}
