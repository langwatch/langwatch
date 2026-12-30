/**
 * The ownerless key one gateway trace project's spans are exported with. The token is readable
 * here; the live repository seals it at rest.
 */
export type StoredGatewayTraceExportKey = Readonly<{
  projectId: string;
  apiKeyId: string;
  token: string;
}>;

/** A stored key whose token the cipher refuses carries the refusal's reason, never a token. */
export type UnreadableGatewayTraceExportKey = Readonly<{
  projectId: string;
  apiKeyId: string;
  unreadable: true;
  reason: string;
}>;

export type FoundGatewayTraceExportKey =
  | StoredGatewayTraceExportKey
  | UnreadableGatewayTraceExportKey;

export abstract class GatewayTraceExportKeyRepository {
  /** The project's key, or an empty list where none was minted yet. */
  abstract findForProject(projectId: string): Promise<FoundGatewayTraceExportKey[]>;
  /** The key ids alone; never opens a token, so an unreadable one cannot fail it. */
  abstract findApiKeyIds(projectId: string): Promise<string[]>;
  /** Stores the key unless the project already holds one, and answers whichever is kept. */
  abstract saveFirst(key: StoredGatewayTraceExportKey): Promise<FoundGatewayTraceExportKey>;
  /** Swaps the key only while the row still holds `replacingApiKeyId`; false when it does not. */
  abstract replaceIfUnchanged(
    input: Readonly<{ key: StoredGatewayTraceExportKey; replacingApiKeyId: string }>,
  ): Promise<boolean>;
}
