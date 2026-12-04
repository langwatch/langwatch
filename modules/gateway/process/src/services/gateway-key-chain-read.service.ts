/**
 * Staff investigation reads of keys' dispatch chains (ADR-202): fenced to one organization,
 * product-managed keys included, each chain resolved the way the key's config bundle is.
 */
import type {
  GatewayKeyDispatchChain,
  GatewayProjectKeyRef,
  VirtualKeyWithScopes,
} from "@langwatch/gateway-contract";

import type { VirtualKeyService } from "../features/virtual-key/services/virtual-key.service.ts";

/** Resolves one key's chain; the config materialiser is the one implementation. */
export type GatewayKeyChainDispatch = Readonly<{
  dispatchChain(vk: VirtualKeyWithScopes): Promise<GatewayKeyDispatchChain>;
}>;

export class GatewayKeyChainReadService {
  private constructor(
    private readonly virtualKeys: Pick<
      VirtualKeyService,
      "findByIdsInternal" | "findRefsForProjectInternal"
    >,
    private readonly dispatch: GatewayKeyChainDispatch,
  ) {}

  static create(input: {
    virtualKeys: Pick<VirtualKeyService, "findByIdsInternal" | "findRefsForProjectInternal">;
    dispatch: GatewayKeyChainDispatch;
  }): GatewayKeyChainReadService {
    return new GatewayKeyChainReadService(input.virtualKeys, input.dispatch);
  }

  /** Each named key's chain, oldest first; another organization's or a missing id is left out. */
  async findKeyDispatchChains(input: {
    organizationId: string;
    virtualKeyIds: readonly string[];
  }): Promise<GatewayKeyDispatchChain[]> {
    const keys = await this.virtualKeys.findByIdsInternal({
      organizationId: input.organizationId,
      ids: [...new Set(input.virtualKeyIds)],
    });
    return Promise.all(keys.map((vk) => this.dispatch.dispatchChain(vk)));
  }

  /** Every key of the organization scoped to, or tracing into, the project, oldest first. */
  async findVirtualKeysForProject(input: {
    organizationId: string;
    projectId: string;
  }): Promise<GatewayProjectKeyRef[]> {
    const refs = await this.virtualKeys.findRefsForProjectInternal(input);
    return refs.map((ref) => ({ id: ref.id, createdAt: ref.createdAt.epochMilliseconds }));
  }
}
