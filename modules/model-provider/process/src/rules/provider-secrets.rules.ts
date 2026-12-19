import {
  isSecretCredentialField,
  MASKED_KEY_PLACEHOLDER,
  ModelProviderCredentialsUnreadableError,
  ModelProviderHeaderValueRequiredError,
  ModelProviderKeyRequiredForNewEndpointError,
  type ModelProviderHeaderWrite,
} from "@langwatch/model-provider-contract";

type Header = { key: string; value: string };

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
 * an endpoint move that would keep an untyped secret is refused.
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
function isGiven(value: unknown): value is string {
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
    ([key, value]) => isSecretCredentialField(key) && isGiven(value),
  );
  const givenNames = new Set(given.map(([key]) => key));
  const kept = Object.entries(storedKeys).filter(
    ([key, value]) =>
      isSecretCredentialField(key) && isGiven(value) && !cleared.has(key) && !givenNames.has(key),
  );

  if (stated && stored?.unreadable && !Object.values(incoming).some(isGiven)) {
    throw new ModelProviderCredentialsUnreadableError(write.provider);
  }

  const next = Object.fromEntries([...publicKeys, ...kept, ...given]);
  return {
    customKeys: next,
    keptSecrets: kept.length,
    endpointMoved: stored !== null && endpointChanged({ next, storedKeys }),
  };
}

/** Whether any endpoint field now names another address than the stored row did. */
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
    (key) => isEndpointField(key) && asAddress(next[key]) !== asAddress(storedKeys[key]),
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
  const extraHeaders = write.extraHeaders.flatMap((header): Header[] => {
    const key = header.key.trim();
    if (key === "") return [];
    if (isGiven(header.value)) return [{ key, value: header.value.trim() }];

    const source = (header.storedKey ?? header.key).trim();
    const kept = storedHeaders.find((each) => each.key === source);
    if (!kept) {
      throw new ModelProviderHeaderValueRequiredError({ provider: write.provider, header: key });
    }
    keptValues += 1;
    return [{ key, value: kept.value }];
  });
  return { extraHeaders, keptValues };
}
