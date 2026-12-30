import {
  isSecretCredentialField,
  MASKED_KEY_PLACEHOLDER,
  ModelProviderCredentialsUnreadableError,
  ModelProviderHeaderValueRequiredError,
  ModelProviderKeyRequiredForNewEndpointError,
  type ModelProviderHeaderWrite,
} from "@langwatch/model-provider-contract";

type Header = { key: string; value: string };

const VERTEX_PLACE_FIELDS: ReadonlySet<string> = new Set(["VERTEXAI_LOCATION", "VERTEXAI_PROJECT"]);

/** What a save asks for. `customKeys` undefined leaves the keys alone; headers likewise. */
type ProviderSecretsWrite = {
  provider: string;
  customKeys?: Record<string, unknown> | null;
  clearedSecrets?: readonly string[];
  extraHeaders?: readonly ModelProviderHeaderWrite[] | null;
};

/** What the row holds now; `null` for a new row. `unreadable`: keys that cannot be decrypted. */
type StoredProviderSecrets = {
  customKeys: Record<string, unknown> | null;
  extraHeaders: readonly Header[];
  unreadable: boolean;
};

/**
 * What a save stores, for every provider and secret, headers included (provider-configuration
 * .feature): a typed value changes a secret, `clearedSecrets` removes it, anything else keeps it;
 * a new endpoint, Vertex AI location or project that would keep an untyped secret is refused.
 */
export function resolveProviderSecrets({
  write,
  stored,
}: {
  write: ProviderSecretsWrite;
  stored: StoredProviderSecrets | null;
}): { customKeys: Record<string, unknown> | null; extraHeaders: Header[] } {
  const keys = resolveKeys({ write, stored });
  const headers = resolveHeaders({ write, stored });

  if (keys.endpointMoved && (keys.keptSecrets > 0 || headers.keptValues > 0)) {
    throw new ModelProviderKeyRequiredForNewEndpointError({ provider: write.provider });
  }
  return { customKeys: keys.customKeys, extraHeaders: headers.extraHeaders };
}

/** A value the caller actually typed: never empty, never the mask a read hands out. */
export function isGivenValue(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value !== MASKED_KEY_PLACEHOLDER;
}

const isEndpointField = (key: string): boolean => /_(BASE_URL|ENDPOINT)$/.test(key);

function resolveKeys({
  write,
  stored,
}: {
  write: ProviderSecretsWrite;
  stored: StoredProviderSecrets | null;
}): { customKeys: Record<string, unknown> | null; keptSecrets: number; endpointMoved: boolean } {
  const cleared = new Set(write.clearedSecrets ?? []);
  if (write.customKeys === undefined && cleared.size === 0) {
    return { customKeys: stored?.customKeys ?? null, keptSecrets: 0, endpointMoved: false };
  }

  const storedKeys = stored?.customKeys ?? {};
  const stated = write.customKeys !== undefined;
  const incoming = write.customKeys ?? {};
  const publicSource = stated ? incoming : storedKeys;
  const publicKeys = Object.entries(publicSource).filter(
    ([key, value]) => !isSecretCredentialField(key) && value !== MASKED_KEY_PLACEHOLDER,
  );
  const given = Object.entries(incoming).filter(
    ([key, value]) => isSecretCredentialField(key) && isGivenValue(value),
  );
  const givenNames = new Set(given.map(([key]) => key));
  const kept = Object.entries(storedKeys).filter(
    ([key, value]) =>
      isSecretCredentialField(key) &&
      isGivenValue(value) &&
      !cleared.has(key) &&
      !givenNames.has(key),
  );

  if (stored?.unreadable && !Object.values(incoming).some(isGivenValue)) {
    throw new ModelProviderCredentialsUnreadableError(write.provider);
  }

  const next = Object.fromEntries([...publicKeys, ...kept, ...given]);
  return {
    customKeys: next,
    keptSecrets: kept.length,
    endpointMoved: stored !== null && endpointChanged({ next, storedKeys }),
  };
}

/** Whether the endpoint, or the Vertex AI location or project, differs from the stored row. */
function endpointChanged({
  next,
  storedKeys,
}: {
  next: Record<string, unknown>;
  storedKeys: Record<string, unknown>;
}): boolean {
  const asAddress = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const fields = new Set([...Object.keys(next), ...Object.keys(storedKeys)]);
  return [...fields].some(
    (key) =>
      (isEndpointField(key) || VERTEX_PLACE_FIELDS.has(key)) &&
      asAddress(next[key]) !== asAddress(storedKeys[key]),
  );
}

function resolveHeaders({
  write,
  stored,
}: {
  write: ProviderSecretsWrite;
  stored: StoredProviderSecrets | null;
}): { extraHeaders: Header[]; keptValues: number } {
  const storedHeaders = stored?.extraHeaders ?? [];
  if (write.extraHeaders == null) {
    return { extraHeaders: [...storedHeaders], keptValues: storedHeaders.length };
  }

  let keptValues = 0;
  const sentKeys = new Set(write.extraHeaders.map(({ key }) => key.trim()));
  const extraHeaders = write.extraHeaders.flatMap((header, index): Header[] => {
    const key = header.key.trim();
    if (key === "") return [];
    if (isGivenValue(header.value)) return [{ key, value: header.value.trim() }];

    const kept = getStoredHeader({
      provider: write.provider,
      header,
      index,
      storedHeaders,
      sentKeys,
    });
    keptValues += 1;
    return [{ key, value: kept.value }];
  });
  return { extraHeaders, keptValues };
}

/**
 * The stored header a valueless one keeps: by `storedKey`, else by its own name. A masked one with
 * no `storedKey` is the previous release's rename: it takes the unclaimed stored header at its
 * position. Drop that with the masked-placeholder tolerance (provider-configuration.feature).
 */
function getStoredHeader({
  provider,
  header,
  index,
  storedHeaders,
  sentKeys,
}: {
  provider: string;
  header: ModelProviderHeaderWrite;
  index: number;
  storedHeaders: readonly Header[];
  sentKeys: ReadonlySet<string>;
}): Header {
  const source = (header.storedKey ?? header.key).trim();
  const byName = storedHeaders.find((each) => each.key === source);
  if (byName) return byName;

  const atPosition = storedHeaders[index];
  const legacyRename =
    header.value === MASKED_KEY_PLACEHOLDER &&
    header.storedKey === undefined &&
    atPosition !== undefined &&
    !sentKeys.has(atPosition.key);
  if (legacyRename) return atPosition;
  throw new ModelProviderHeaderValueRequiredError({ provider, header: header.key.trim() });
}
