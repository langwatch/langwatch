/**
 * The key a gateway trace project's spans are exported with: ownerless, hidden, holding only
 * `traces:create`, minted once and never read from `Project.apiKey`. Its id moves the bundle's
 * ETag, so a replaced key reaches every pod on its next poll.
 */
import { type ApiKeyApi, TRACE_EXPORT_API_KEY_NAME } from "@langwatch/api-key-contract";
import { GatewayTraceExportKeyUnreadableError } from "@langwatch/gateway-contract";
import { createLogger, type Logger } from "@langwatch/observability";

import type {
  FoundGatewayTraceExportKey,
  GatewayTraceExportKeyRepository,
  StoredGatewayTraceExportKey,
  UnreadableGatewayTraceExportKey,
} from "../repositories/gateway-trace-export-key.repository.ts";

type TraceExportKeyOptions = {
  repository: GatewayTraceExportKeyRepository;
  apiKeys: TraceExportKeyApis;
  /** Where the replacement warnings go; the trace-export key logger by default. */
  logger?: Pick<Logger, "warn">;
};
type TraceExportKeyApis = Pick<ApiKeyApi, "create" | "revokeSystemManagedKey">;
type TraceProject = { organizationId: string; projectId: string };

const TRACE_EXPORT_PERMISSIONS: readonly string[] = ["traces:create"];

export class GatewayTraceExportKeyService {
  private constructor(
    private readonly options: TraceExportKeyOptions,
    private readonly logger: Pick<Logger, "warn">,
  ) {}

  static create(options: TraceExportKeyOptions): GatewayTraceExportKeyService {
    return new GatewayTraceExportKeyService(
      options,
      options.logger ?? createLogger("langwatch:gateway:trace-export-key"),
    );
  }

  /** The id of the project's key, or an empty list before its first bundle mints one. */
  findKeyIds(projectId: string): Promise<string[]> {
    return this.options.repository.findApiKeyIds(projectId);
  }

  /** The project's export token, minted on first use and again when the stored one is sealed. */
  async tokenFor(input: TraceProject): Promise<string> {
    const [stored] = await this.options.repository.findForProject(input.projectId);
    if (!stored) return this.mintFirst({ input });
    if ("token" in stored) return stored.token;

    return this.replaceUnreadable({ input, stale: stored });
  }

  /** `handedOff` marks the one allowed swap between the two paths, so they cannot loop. */
  private async mintFirst({
    input,
    handedOff = false,
  }: {
    input: TraceProject;
    handedOff?: boolean;
  }): Promise<string> {
    const minted = await this.mint(input);
    const stored = await this.guardingMint({
      input,
      minted,
      write: () => this.options.repository.saveFirst(minted),
    });
    if (stored.landed) return minted.token;

    const kept = stored.value;
    if (kept.apiKeyId === minted.apiKeyId) return minted.token;

    await this.revokeQuietly({ input, apiKeyId: minted.apiKeyId });
    if ("token" in kept) return kept.token;

    if (handedOff) throw new GatewayTraceExportKeyUnreadableError(input.projectId);

    return this.replaceUnreadable({ input, stale: kept, handedOff: true });
  }

  /** Swaps only while the row still holds the key seen unreadable, so one racing pod wins. */
  private async replaceUnreadable({
    input,
    stale,
    handedOff = false,
  }: {
    input: TraceProject;
    stale: UnreadableGatewayTraceExportKey;
    handedOff?: boolean;
  }): Promise<string> {
    this.logger.warn(
      { projectId: input.projectId, reason: stale.reason },
      "Our encryption key cannot open the stored trace-export token; minting a replacement",
    );
    const minted = await this.mint(input);
    const replaced = await this.guardingMint({
      input,
      minted,
      write: () =>
        this.options.repository.replaceIfUnchanged({
          key: minted,
          replacingApiKeyId: stale.apiKeyId,
        }),
    });
    if (replaced.landed || replaced.value) {
      await this.revokeQuietly({ input, apiKeyId: stale.apiKeyId });
      return minted.token;
    }

    await this.revokeQuietly({ input, apiKeyId: minted.apiKeyId });
    const [winner] = await this.options.repository.findForProject(input.projectId);
    // The row vanished between our read and the guarded replace: store a fresh first key.
    if (!winner) {
      if (handedOff) throw new GatewayTraceExportKeyUnreadableError(input.projectId);

      return this.mintFirst({ input, handedOff: true });
    }

    return tokenOf(winner);
  }

  /**
   * A failed write may still have committed: `landed` then stands in for its answer and the
   * error is only logged. Otherwise the minted key is revoked and the error rethrown. If the
   * re-read fails, the key stays live (a stray beats a dead token) and the error is rethrown.
   */
  private async guardingMint<T>({
    input,
    minted,
    write,
  }: {
    input: TraceProject;
    minted: StoredGatewayTraceExportKey;
    write: () => Promise<T>;
  }): Promise<{ landed: true } | { landed: false; value: T }> {
    try {
      return { landed: false, value: await write() };
    } catch (error) {
      const { apiKeyId } = minted;
      if (await this.wasStored({ input, apiKeyId, error })) {
        this.logger.warn(
          { projectId: input.projectId, apiKeyId, error },
          "A trace-export key write threw after it was stored; keeping it",
        );
        return { landed: true };
      }
      await this.revokeQuietly({ input, apiKeyId });
      throw error;
    }
  }

  /** A re-read that fails rethrows the write's own error, with the key left live. */
  private async wasStored({
    input,
    apiKeyId,
    error,
  }: {
    input: TraceProject;
    apiKeyId: string;
    error: unknown;
  }): Promise<boolean> {
    try {
      return (await this.options.repository.findApiKeyIds(input.projectId)).includes(apiKeyId);
    } catch (rereadError) {
      this.logger.warn(
        { projectId: input.projectId, apiKeyId, error: rereadError },
        "Could not tell whether a trace-export key was stored; leaving it live",
      );
      throw error;
    }
  }

  private async mint(input: TraceProject): Promise<StoredGatewayTraceExportKey> {
    const { token, apiKey } = await this.options.apiKeys.create({
      isSystemManaged: true,
      name: TRACE_EXPORT_API_KEY_NAME,
      description: "Exports one project's gateway spans. Holds only traces:create.",
      userId: null,
      createdByUserId: null,
      organizationId: input.organizationId,
      permissionMode: "restricted",
      permissions: [...TRACE_EXPORT_PERMISSIONS],
      bindings: [{ role: "CUSTOM", scopeType: "PROJECT", scopeId: input.projectId }],
    });

    return { projectId: input.projectId, apiKeyId: apiKey.id, token };
  }

  private async revokeQuietly({
    input,
    apiKeyId,
  }: {
    input: TraceProject;
    apiKeyId: string;
  }): Promise<void> {
    try {
      const revoked = await this.options.apiKeys.revokeSystemManagedKey({
        apiKeyId,
        organizationId: input.organizationId,
      });
      if (!revoked) {
        this.logger.warn(
          { projectId: input.projectId, apiKeyId },
          "The api-key service refused to revoke a trace-export key",
        );
      }
    } catch (error) {
      this.logger.warn(
        { projectId: input.projectId, apiKeyId, error },
        "Could not revoke a trace-export key",
      );
    }
  }
}

function tokenOf(key: FoundGatewayTraceExportKey): string {
  if ("token" in key) return key.token;

  throw new GatewayTraceExportKeyUnreadableError(key.projectId);
}
