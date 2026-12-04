/** A credential field naming where the provider is reached, such as `OPENAI_BASE_URL`. */
const ADDRESS_FIELD = /(_BASE_URL|_ENDPOINT)$/;

/**
 * Whether a provider write names an address this process will call (ADR-219 `sendsToUrl`): a
 * filled address field among its custom keys. A write naming none reaches only the vendor's own.
 */
export function namesProviderAddress(input: Readonly<Record<string, unknown>>): boolean {
  const keys = input.customKeys;
  if (typeof keys !== "object" || keys === null) return false;

  return Object.entries(keys).some(
    ([field, value]) =>
      ADDRESS_FIELD.test(field) && typeof value === "string" && value.trim() !== "",
  );
}
