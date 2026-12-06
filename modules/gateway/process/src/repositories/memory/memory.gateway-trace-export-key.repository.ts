import {
  GatewayTraceExportKeyRepository,
  type FoundGatewayTraceExportKey,
  type StoredGatewayTraceExportKey,
} from "../gateway-trace-export-key.repository.ts";

export class MemoryGatewayTraceExportKeyRepository extends GatewayTraceExportKeyRepository {
  readonly #keys = new Map<string, StoredGatewayTraceExportKey>();
  readonly #unreadable = new Set<string>();

  private constructor() {
    super();
  }

  static create(): MemoryGatewayTraceExportKeyRepository {
    return new MemoryGatewayTraceExportKeyRepository();
  }

  /** Models a token sealed under another key: unreadable until a replace stores a new one. */
  makeUnreadable(projectId: string): void {
    if (this.#keys.has(projectId)) this.#unreadable.add(projectId);
  }

  async findForProject(projectId: string): Promise<FoundGatewayTraceExportKey[]> {
    const key = this.#keys.get(projectId);
    return key ? [this.#found(key)] : [];
  }

  async findApiKeyIds(projectId: string): Promise<string[]> {
    const key = this.#keys.get(projectId);
    return key ? [key.apiKeyId] : [];
  }

  async saveFirst(key: StoredGatewayTraceExportKey): Promise<FoundGatewayTraceExportKey> {
    const kept = this.#keys.get(key.projectId) ?? key;
    this.#keys.set(key.projectId, kept);
    return this.#found(kept);
  }

  async replaceIfUnchanged({
    key,
    replacingApiKeyId,
  }: Readonly<{ key: StoredGatewayTraceExportKey; replacingApiKeyId: string }>): Promise<boolean> {
    if (this.#keys.get(key.projectId)?.apiKeyId !== replacingApiKeyId) return false;

    this.#keys.set(key.projectId, key);
    this.#unreadable.delete(key.projectId);
    return true;
  }

  #found(key: StoredGatewayTraceExportKey): FoundGatewayTraceExportKey {
    return this.#unreadable.has(key.projectId)
      ? {
          projectId: key.projectId,
          apiKeyId: key.apiKeyId,
          unreadable: true,
          reason: "sealed under another key",
        }
      : key;
  }
}
