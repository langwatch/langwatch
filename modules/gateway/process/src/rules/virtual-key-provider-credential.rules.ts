import {
  type ModelProvider,
  type VirtualKeyProviderCredentialKeys,
  type VirtualKeyProviderCredentialSummary,
  virtualKeyProviderCredentialKindSchema,
} from "@langwatch/gateway-contract";
import { z } from "zod";

/**
 * How a key's own provider credential rests in `VirtualKey.providerCredential`: the secret fields
 * sealed with the process cipher, the rest in clear so reads never open the seal.
 */
const storedProviderCredentialSchema = z.object({
  kind: virtualKeyProviderCredentialKindSchema,
  provider: z.string().min(1),
  baseUrl: z.string().nullable(),
  models: z.array(z.string()).nullable(),
  updatedAt: z.string(),
  sealedKeys: z.string().min(1),
});
export type StoredProviderCredential = z.infer<typeof storedProviderCredentialSchema>;

/** The seal and its opening, as the repositories hold them. */
export type ProviderCredentialCipher = Readonly<{
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
}>;

/** The stored column value for a credential, its secret fields sealed. */
export function sealProviderCredential({
  keys,
  cipher,
  updatedAt,
}: {
  keys: VirtualKeyProviderCredentialKeys;
  cipher: ProviderCredentialCipher;
  updatedAt: string;
}): StoredProviderCredential {
  return {
    kind: keys.kind,
    provider: keys.provider,
    baseUrl: keys.baseUrl,
    models: keys.models,
    updatedAt,
    sealedKeys: cipher.encrypt(JSON.stringify(keys.customKeys)),
  };
}

/**
 * What a read may show of the stored column: kind, base URL, models, when it changed. Never the
 * sealed field. A value that does not parse reads as unknown kind-less garbage and shows nothing.
 */
export function toProviderCredentialSummary(
  raw: unknown,
): VirtualKeyProviderCredentialSummary | null {
  const parsed = storedProviderCredentialSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { kind, baseUrl, models, updatedAt } = parsed.data;
  return { kind, baseUrl, models, updatedAt };
}

/** True when the column holds anything at all: a key with a stored value never falls back. */
export function hasStoredProviderCredential(raw: unknown): boolean {
  return raw !== null && raw !== undefined;
}

/** Whether a key routes on its own credential: any stored value counts, readable or not. */
export function ownsProviderCredential(vk: {
  providerCredential?: VirtualKeyProviderCredentialSummary | null;
  hasProviderCredential?: boolean;
}): boolean {
  return vk.hasProviderCredential === true || Boolean(vk.providerCredential);
}

/**
 * Opens the stored credential for the gateway bundle. Null when there is none or the seal will
 * not open; the caller then dispatches to nothing rather than to anyone else's providers.
 */
export function decodeProviderCredential({
  raw,
  cipher,
}: {
  raw: unknown;
  cipher: ProviderCredentialCipher | undefined;
}): VirtualKeyProviderCredentialKeys | null {
  const parsed = storedProviderCredentialSchema.safeParse(raw);
  if (!parsed.success || !cipher) return null;
  try {
    const keys = z
      .record(z.string(), z.string())
      .parse(JSON.parse(cipher.decrypt(parsed.data.sealedKeys)));
    return {
      kind: parsed.data.kind,
      provider: parsed.data.provider,
      baseUrl: parsed.data.baseUrl,
      models: parsed.data.models,
      customKeys: keys,
    };
  } catch {
    return null;
  }
}

/** Provider ids a key's own credential dispatches under: never a stored model provider row. */
export const OWN_CREDENTIAL_PROVIDER_ID_PREFIX = "vkcred_";

/**
 * The key's own credential as the one provider row its bundle dispatches to. Synthesized, never
 * stored, so no scope graph and no other key can reach it. The bag is already open.
 */
export function ownCredentialProviderRow({
  virtualKey,
  keys,
}: {
  virtualKey: { id: string; organizationId: string; createdAt: ModelProvider["createdAt"] };
  keys: VirtualKeyProviderCredentialKeys;
}): ModelProvider {
  return {
    id: `${OWN_CREDENTIAL_PROVIDER_ID_PREFIX}${virtualKey.id}`,
    organizationId: virtualKey.organizationId,
    name: keys.kind,
    provider: keys.provider,
    routingHandle: keys.kind,
    enabled: true,
    customKeys: { ...keys.customKeys },
    extraHeaders: null,
    customModels: null,
    customEmbeddingsModels: null,
    deploymentMapping: null,
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    rotationPolicy: "MANUAL",
    providerConfig: null,
    fallbackPriorityGlobal: null,
    langySkipPermissionsModels: null,
    healthStatus: "HEALTHY",
    circuitOpenedAt: null,
    lastHealthCheckAt: null,
    disabledAt: null,
    createdAt: virtualKey.createdAt,
    updatedAt: virtualKey.createdAt,
  };
}
