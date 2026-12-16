/**
 * A project's managed model key, which a LangWatch API key resolves to (ruling 8): keyed
 * `lwm_<projectId>`, with its own purpose so no customer list shows it.
 */
import { SYSTEM_ACTORS } from "@langwatch/authorization";
import {
  defaultVirtualKeyConfig,
  virtualKeyConfigSchema,
  VirtualKeyNotFoundError,
  type VirtualKeyWithScopes,
} from "@langwatch/gateway-contract";

import type { GatewayAuditRepository } from "../../../repositories/gateway-audit.repository.ts";
import type { GatewayChangeEventsRepository } from "../../../repositories/gateway-change-event.repository.ts";
import type { GatewayTransactionRepository } from "../../../repositories/gateway-transaction.repository.ts";
import type { GatewayVirtualKeyRepository } from "../../../repositories/gateway-virtual-key.repository.ts";
import type { GatewayVirtualKeyCrypto } from "./virtual-key-crypto.service.ts";
import { VirtualKeyValidationService } from "./virtual-key-validation.service.ts";

type ManagedKeyInput = { id: string; organizationId: string; projectId: string };

/** A row on the project's id serves only as that project's own managed model key. */
function ownManagedKey(key: VirtualKeyWithScopes, input: ManagedKeyInput): VirtualKeyWithScopes {
  if (key.purpose !== "LANGWATCH_MODELS" || key.organizationId !== input.organizationId) {
    throw new VirtualKeyNotFoundError();
  }
  return key;
}

type VirtualKeyLangwatchModelsCollaborators = Readonly<{
  transactions: GatewayTransactionRepository;
  repository: GatewayVirtualKeyRepository;
  changeEvents: GatewayChangeEventsRepository;
  auditLog: GatewayAuditRepository;
  crypto: GatewayVirtualKeyCrypto;
}>;

export class VirtualKeyLangwatchModelsService {
  static create(
    collaborators: VirtualKeyLangwatchModelsCollaborators,
  ): VirtualKeyLangwatchModelsService {
    return new VirtualKeyLangwatchModelsService(collaborators);
  }

  private constructor(private readonly collaborators: VirtualKeyLangwatchModelsCollaborators) {}

  /**
   * Inserted once: a concurrent insert that lost on the primary key reads the winner back. The key
   * is derived (the LangWatch key, models:call and the flag are checked on every resolve), so a
   * revoked or disabled one is healed rather than refused.
   */
  async ensure(input: ManagedKeyInput): Promise<VirtualKeyWithScopes> {
    const { transactions, repository, changeEvents, auditLog, crypto } = this.collaborators;
    const existing = await repository.findByIdGlobal(input.id);
    if (existing) return this.healed(ownManagedKey(existing, input));
    const secret = crypto.mintSecret();
    const { displayPrefix } = crypto.parseSecret(secret);
    const hashedSecret = crypto.hashSecret(secret);
    try {
      return await transactions.run(async (tx) => {
        const vk = await repository.create(
          {
            id: input.id,
            organizationId: input.organizationId,
            name: "LangWatch models",
            hashedSecret,
            displayPrefix,
            config: virtualKeyConfigSchema.parse(defaultVirtualKeyConfig()),
            createdById: SYSTEM_ACTORS.readThroughMint,
            scopes: [{ scopeType: "PROJECT", scopeId: input.projectId }],
            traceProjectId: input.projectId,
            purpose: "LANGWATCH_MODELS",
          },
          tx,
        );
        await changeEvents.append(
          { organizationId: input.organizationId, kind: "VK_CREATED", virtualKeyId: vk.id },
          tx,
        );
        await auditLog.append(
          {
            organizationId: input.organizationId,
            projectId: null,
            actorUserId: SYSTEM_ACTORS.readThroughMint,
            action: "gateway.virtual_key.created",
            targetKind: "virtual_key",
            targetId: vk.id,
            after: VirtualKeyValidationService.serialiseForAudit(vk),
          },
          tx,
        );
        return vk;
      });
    } catch (error) {
      const raced = await repository.findByIdGlobal(input.id);
      if (raced) return this.healed(ownManagedKey(raced, input));
      throw error;
    }
  }

  /** A heal is the system's change, audited as an enable under the read-through actor. */
  private async healed(key: VirtualKeyWithScopes): Promise<VirtualKeyWithScopes> {
    if (key.status === "ACTIVE") return key;
    const { transactions, repository, changeEvents, auditLog } = this.collaborators;
    const { id, organizationId } = key;
    return transactions.run(async (tx) => {
      const vk = await repository.reactivateManaged({ id, organizationId }, tx);
      await changeEvents.append({ organizationId, kind: "VK_ENABLED", virtualKeyId: id }, tx);
      await auditLog.append(
        {
          organizationId,
          projectId: null,
          actorUserId: SYSTEM_ACTORS.readThroughMint,
          action: "gateway.virtual_key.enabled",
          targetKind: "virtual_key",
          targetId: id,
          before: VirtualKeyValidationService.serialiseForAudit(key),
          after: VirtualKeyValidationService.serialiseForAudit(vk),
        },
        tx,
      );
      return vk;
    });
  }
}
