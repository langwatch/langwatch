/** Which addresses a provider row can name are the vendor's own, whose shutdown days hold there. */

/** The hosts of the vendors whose address a row can change; a regional one is below its host. */
const VENDOR_HOSTS = ["api.openai.com", "api.anthropic.com", "mistral.ai"];

/** Whether an address is a vendor's own, as https://eu.api.openai.com/v1 is OpenAI's. */
export function isVendorAddress(address: string): boolean {
  const [, named = ""] =
    /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^/?#@]*@)?([^/?#:]*)/i.exec(address) ?? [];
  const host = named.toLowerCase();
  return VENDOR_HOSTS.some((vendor) => host === vendor || host.endsWith(`.${vendor}`));
}

/** The addresses saved on a provider row. */
export function savedAddressesOf(customKeys: unknown): string[] {
  return Object.entries({ ...Object(customKeys) }).flatMap(([key, value]) =>
    typeof value === "string" && value.trim() !== "" && /_(BASE_URL|ENDPOINT)$/.test(key)
      ? [value.trim()]
      : [],
  );
}
