/** Which person and API key a new model provider descends from (ADR-210). */
import { type ApiKey, lineageInheritedFrom } from "@langwatch/api-key-contract";
import type { PrincipalRef } from "@langwatch/authorization";
import type { ModelProviderRequester } from "@langwatch/model-provider-contract";

/** The key and its owner a key route's request came in as; a legacy project key names nobody. */
export function modelProviderRequesterOf({
  credential,
}: {
  credential: Readonly<{ principal: PrincipalRef; userId: string | null }> | null;
}): ModelProviderRequester {
  if (!credential) return { apiKeyId: null, userId: null };

  return {
    apiKeyId: credential.principal.type === "apiKey" ? credential.principal.id : null,
    userId: credential.userId,
  };
}

/** The requesting key's person, then the person the request names, then the signed-in actor. */
export function modelProviderLineageOf({
  requestedBy,
  requesting,
  actorId,
}: {
  requestedBy: ModelProviderRequester | undefined;
  requesting: Pick<ApiKey, "id" | "userId" | "lineageUserId"> | null;
  actorId: string | undefined;
}): Readonly<{ userId: string | null; apiKeyId: string | null }> {
  const inherited = requesting ? lineageInheritedFrom({ key: requesting }).userId : null;

  return {
    userId: inherited ?? requestedBy?.userId ?? actorId ?? null,
    apiKeyId: requestedBy?.apiKeyId ?? null,
  };
}
