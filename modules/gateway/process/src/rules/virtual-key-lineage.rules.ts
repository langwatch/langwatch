/** Which person and API key a virtual key descends from, and who it answers to (ADR-210). */
import { type ApiKey, lineageInheritedFrom } from "@langwatch/api-key-contract";
import type {
  GatewayCredentialRequester,
  GatewayVirtualKeyRecord,
} from "@langwatch/gateway-contract";

export type VirtualKeyLineage = Readonly<{ userId: string | null; apiKeyId: string | null }>;

/** The principal first, then the requesting key's person, then the signed-in person who asked. */
export function virtualKeyLineageOf({
  principalUserId,
  requestedBy,
  requesting,
}: {
  principalUserId: string | null | undefined;
  requestedBy: GatewayCredentialRequester | undefined;
  requesting: Pick<ApiKey, "id" | "userId" | "lineageUserId"> | null;
}): VirtualKeyLineage {
  const inherited = requesting ? lineageInheritedFrom({ key: requesting }).userId : null;

  return {
    userId: principalUserId ?? inherited ?? requestedBy?.userId ?? null,
    apiKeyId: requestedBy?.apiKeyId ?? null,
  };
}

/** Who a stored key answers to: a person, or nobody for a product-managed key. */
export type VirtualKeyPerson = { kind: "person"; userId: string } | { kind: "nobody" };

/** The person a stored key answers to: its lineage, else its principal for a key from before. */
export function virtualKeyPersonOf({
  key,
}: {
  key: Pick<GatewayVirtualKeyRecord, "lineageUserId" | "principalUserId">;
}): VirtualKeyPerson {
  const userId = key.lineageUserId ?? key.principalUserId;
  return userId ? { kind: "person", userId } : { kind: "nobody" };
}
