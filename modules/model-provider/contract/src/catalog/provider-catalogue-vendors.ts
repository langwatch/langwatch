/**
 * The catalogue files a model under its vendor's id, not always the provider's. Listing,
 * metadata, shutdown and pickability lookups read this map; tier grammars and `latest` do not.
 * Spec: specs/model-providers/provider-catalogue-vendors.feature
 */
const CATALOGUE_VENDORS_BY_PROVIDER: Readonly<Record<string, readonly string[]>> = {
  mistral: ["mistralai"],
  voyage: ["voyageai", "voyage"],
};

/** Providers whose API also serves names the catalogue lacks: Mistral's `-latest` aliases. */
const SERVES_IDS_OUTSIDE_THE_CATALOGUE: ReadonlySet<string> = new Set(["mistral"]);

/** Whether a call may name a model this provider's catalogue list does not carry. */
export function servesIdsOutsideCatalogue(provider: string): boolean {
  return SERVES_IDS_OUTSIDE_THE_CATALOGUE.has(provider);
}

/** The catalogue vendor ids a provider's models sit under: the provider id unless mapped. */
export function catalogueVendorsOf(provider: string): readonly string[] {
  return Object.hasOwn(CATALOGUE_VENDORS_BY_PROVIDER, provider)
    ? (CATALOGUE_VENDORS_BY_PROVIDER[provider] ?? [provider])
    : [provider];
}

/** A model id without its provider or vendor part: `mistralai/x` is `x`. */
export function bareModelIdOf(modelId: string): string {
  return modelId.slice(modelId.indexOf("/") + 1);
}

/** The catalogue ids a `<provider>/<id>` call stands for under the provider's other vendors. */
export function vendorCatalogueIdsOf(modelId: string): string[] {
  const slash = modelId.indexOf("/");
  if (slash === -1) return [];
  const provider = modelId.slice(0, slash);
  const bare = bareModelIdOf(modelId);
  return catalogueVendorsOf(provider)
    .filter((vendor) => vendor !== provider)
    .map((vendor) => `${vendor}/${bare}`);
}

const PROVIDER_BY_CATALOGUE_VENDOR: ReadonlyMap<string, string> = new Map(
  Object.entries(CATALOGUE_VENDORS_BY_PROVIDER).flatMap(([provider, vendors]) =>
    vendors.map((vendor) => [vendor, provider] as const),
  ),
);

/** The id a call names a catalogue model by: `mistralai/x` is called as `mistral/x`. */
export function providerModelIdOf(catalogueId: string): string {
  const slash = catalogueId.indexOf("/");
  const provider = PROVIDER_BY_CATALOGUE_VENDOR.get(catalogueId.slice(0, slash));
  return slash === -1 || provider === undefined
    ? catalogueId
    : `${provider}${catalogueId.slice(slash)}`;
}
