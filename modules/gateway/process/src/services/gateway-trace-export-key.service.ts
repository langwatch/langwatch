/**
 * The key a gateway trace project's spans are exported with: ownerless, hidden, holding only
 * `traces:create`, minted once and never read from `Project.apiKey`. Its id moves the bundle's
 * ETag, so a replaced key reaches every pod on its next poll.
 */
import { type ApiKeyApi, TRACE_EXPORT_API_KEY_NAME } from "@langwatch/api-key-contract";
import { GatewayTraceExportKeyUnreadableError } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";

import type {
  FoundGatewayTraceExportKey,
  GatewayTraceExportKeyRepository,
  StoredGatewayTraceExportKey,
  UnreadableGatewayTraceExportKey,
} from "../repositories/gateway-trace-export-key.repository.ts";

const logger = createLogger("langwatch:gateway:trace-export-key");

type TraceExportKeyApis = Pick<ApiKeyApi, "create" | "revokeSystemManagedKey">;
type TraceProject = { organizationId: string; projectId: string };

const TRACE_EXPORT_PERMISSIONS: readonly string[] = ["traces:create"];

export class GatewayTraceExportKeyService {
  private constructor(
    private readonly options: {
      repository: GatewayTraceExportKeyRepository;
      apiKeys: TraceExportKeyApis;
    },
  ) {}

  static create(options: {
    repository: GatewayTraceExportKeyRepository;
    apiKeys: TraceExportKeyApis;
  }): GatewayTraceExportKeyService {
    return new GatewayTraceExportKeyService(options);
  }

  /** The id of the project's key, or an empty list before its first bundle mints one. */
  findKeyIds(projectId: string): Promise<string[]> {
    return this.options.repository.findApiKeyIds(projectId);
  }

  /** The project's export token, minted on first use and again when the stored one is sealed. */
  async tokenFor(input: TraceProject): Promise<string> {
    const [stored] = await this.options.repository.findForProject(input.projectId);
    if (!stored) return this.mintFirst(input);
    if ("token" in stored) return stored.token;

    return this.replaceUnreadable({ input, stale: stored });
  }

  private async mintFirst(input: TraceProject): Promise<string> {
    const minted = await this.mint(input);
    const kept = await this.options.repository.saveFirst(minted);
    if (kept.apiKeyId !== minted.apiKeyId) {
      await this.revokeQuietly({ input, apiKeyId: minted.apiKeyId });
    }

    return tokenOf(kept);
  }

  /** Swaps only while the row still holds the key seen unreadable, so one racing pod wins. */
  private async replaceUnreadable({
    input,
    stale,
  }: {
    input: TraceProject;
    stale: UnreadableGatewayTraceExportKey;
  }): Promise<string> {
    logger.warn(
      { projectId: input.projectId },
      "Our encryption key cannot open the stored trace-export token; minting a replacement",
    );
    const minted = await this.mint(input);
    const won = await this.options.repository.replaceIfUnchanged({
      key: minted,
      replacingApiKeyId: stale.apiKeyId,
    });
    if (won) {
      await this.revokeQuietly({ input, apiKeyId: stale.apiKeyId });
      return minted.token;
    }

    await this.revokeQuietly({ input, apiKeyId: minted.apiKeyId });
    const [winner] = await this.options.repository.findForProject(input.projectId);
    if (!winner) throw new GatewayTraceExportKeyUnreadableError(input.projectId);

    return tokenOf(winner);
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
      await this.options.apiKeys.revokeSystemManagedKey({
        apiKeyId,
        organizationId: input.organizationId,
      });
    } catch (error) {
      logger.warn({ projectId: input.projectId, error }, "Could not revoke a trace-export key");
    }
  }
}

function tokenOf(key: FoundGatewayTraceExportKey): string {
  if ("token" in key) return key.token;

  throw new GatewayTraceExportKeyUnreadableError(key.projectId);
}
