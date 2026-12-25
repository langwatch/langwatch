import {
  GatewayTraceExportKeyRepository,
  type FoundGatewayTraceExportKey,
  type StoredGatewayTraceExportKey,
} from "../gateway-trace-export-key.repository.ts";

type WriteMethod = "saveFirst" | "replaceIfUnchanged";

export class MemoryGatewayTraceExportKeyRepository extends GatewayTraceExportKeyRepository {
  readonly #keys = new Map<string, StoredGatewayTraceExportKey>();
  readonly #unreadable = new Set<string>();
  #hideNextRead = false;
  #failIdReads = false;
  #sealNextSave = false;
  #vanishOnNextReplace = false;
  #failNextWrite: { method: WriteMethod; commitFirst: boolean } | undefined;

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

  /** The next `findForProject` sees no row, as a read racing another pod's first store would. */
  hideNextRead(): void {
    this.#hideNextRead = true;
  }

  /** Every `findApiKeyIds` throws, as a database that went away after a failed write would. */
  failIdReads(): void {
    this.#failIdReads = true;
  }

  /** The next `saveFirst` finds another writer's row that this deployment cannot open. */
  sealNextSave(): void {
    this.#sealNextSave = true;
  }

  /** The next `replaceIfUnchanged` finds the row deleted since the caller read it. */
  vanishOnNextReplace(): void {
    this.#vanishOnNextReplace = true;
  }

  /**
   * The next write to `method` throws; `commitFirst` stores it first, as a reset after
   * commit would. The fault stays armed until that method runs.
   */
  failNextWrite({
    method,
    commitFirst = false,
  }: {
    method: WriteMethod;
    commitFirst?: boolean;
  }): void {
    this.#failNextWrite = { method, commitFirst };
  }

  async findForProject(projectId: string): Promise<FoundGatewayTraceExportKey[]> {
    if (this.#hideNextRead) {
      this.#hideNextRead = false;
      return [];
    }
    const key = this.#keys.get(projectId);
    return key ? [this.#found(key)] : [];
  }

  async findApiKeyIds(projectId: string): Promise<string[]> {
    if (this.#failIdReads) throw new Error("ids unavailable");

    const key = this.#keys.get(projectId);
    return key ? [key.apiKeyId] : [];
  }

  async saveFirst(key: StoredGatewayTraceExportKey): Promise<FoundGatewayTraceExportKey> {
    if (this.#sealNextSave) {
      this.#sealNextSave = false;
      this.#keys.set(key.projectId, { ...key, apiKeyId: "key-elsewhere" });
      this.#unreadable.add(key.projectId);
    }
    const commit = () => {
      const kept = this.#keys.get(key.projectId) ?? key;
      this.#keys.set(key.projectId, kept);
      return this.#found(kept);
    };
    return this.#guardedWrite({ method: "saveFirst", write: commit });
  }

  async replaceIfUnchanged({
    key,
    replacingApiKeyId,
  }: Readonly<{ key: StoredGatewayTraceExportKey; replacingApiKeyId: string }>): Promise<boolean> {
    if (this.#vanishOnNextReplace) {
      this.#vanishOnNextReplace = false;
      this.#keys.delete(key.projectId);
      this.#unreadable.delete(key.projectId);
    }
    return this.#guardedWrite({
      method: "replaceIfUnchanged",
      write: () => {
        if (this.#keys.get(key.projectId)?.apiKeyId !== replacingApiKeyId) return false;

        this.#keys.set(key.projectId, key);
        this.#unreadable.delete(key.projectId);
        return true;
      },
    });
  }

  #guardedWrite<T>({ method, write }: { method: WriteMethod; write: () => T }): T {
    const failing = this.#failNextWrite;
    if (failing?.method !== method) return write();

    this.#failNextWrite = undefined;
    if (failing.commitFirst) write();
    throw new Error("database unavailable");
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
