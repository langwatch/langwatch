/** The header an Azure API gateway reads its key from, as the settings drawer saves it. */
const API_KEY_HEADER = "api-key";

/** The value of a row's saved `api-key` header, matched in any letter case; empty when none. */
export function apiKeyHeaderValue(extraHeaders: unknown): string {
  if (!Array.isArray(extraHeaders)) return "";
  for (const header of extraHeaders as unknown[]) {
    if (typeof header !== "object" || header === null) continue;
    const { key, value } = header as { key?: unknown; value?: unknown };
    if (typeof key !== "string" || key.trim().toLowerCase() !== API_KEY_HEADER) continue;
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}
