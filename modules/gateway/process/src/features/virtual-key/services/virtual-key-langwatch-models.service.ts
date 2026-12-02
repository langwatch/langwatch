/**
 * A project's managed model key, which a LangWatch API key resolves to (ruling 8): keyed
 * `lwm_<projectId>`, with its own purpose so no customer list shows it.
 */
import { SYSTEM_ACTORS } from "@langwatch/authorization";
import {
  defaultVirtualKeyConfig,
  virtualKeyConfigSchema,
  type VirtualKeyWithScopes,
} from "@langwatch/gateway-contract";

import type { GatewayChangeEventsRepository } from "../../../repositories/gateway-change-event.repository.ts";
import type { GatewayTransactionRepository } from "../../../repositories/gateway-transaction.repository.ts";
import type { GatewayVirtualKeyRepository } from "../../../repositories/gateway-virtual-key.repository.ts";
import type { GatewayVirtualKeyCrypto } from "./virtual-key-crypto.service.ts";

type VirtualKeyLangwatchModelsCollaborators = Readonly<{
  transactions: GatewayTransactionRepository;
  repository: GatewayVirtualKeyRepository;
  changeEvents: GatewayChangeEventsRepository;
  crypto: GatewayVirtualKeyCrypto;
}>;

export class VirtualKeyLangwatchModelsService {
  static create(
    collaborators: VirtualKeyLangwatchModelsCollaborators,
  ): VirtualKeyLangwatchModelsService {
    return new VirtualKeyLangwatchModelsService(collaborators);
  }

  private constructor(private readonly collaborators: VirtualKeyLangwatchModelsCollaborators) {}

  /** Inserted once: a concurrent insert that lost on the primary key reads the winner back. */
  async ensure(input: {
    id: string;
    organizationId: string;
    projectId: string;
  }): Promise<VirtualKeyWithScopes> {
    const { transactions, repository, changeEvents, crypto } = this.collaborators;
    const existing = await repository.findByIdGlobal(input.id);
    if (existing) return existing;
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
        return vk;
      });
    } catch (error) {
      const raced = await repository.findByIdGlobal(input.id);
      if (raced) return raced;
      throw error;
    }
  }
}
