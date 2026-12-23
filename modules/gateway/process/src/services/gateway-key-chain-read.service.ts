/**
 * Staff investigation reads of virtual keys (ADR-202): dispatch chains fenced to one
 * organization, product-managed keys included, each chain resolved the way the key's config
 * bundle is; and a key's owner and lifecycle by id, across organizations, with no key material.
 */
import type {
  GatewayKeyDispatchChain,
  GatewayProjectKeyRef,
  GatewayVirtualKeyOpsFacts,
  VirtualKeyWithScopes,
} from "@langwatch/gateway-contract";

import type { VirtualKeyService } from "../features/virtual-key/services/virtual-key.service.ts";

/** Resolves one key's chain; the config materialiser is the one implementation. */
export type GatewayKeyChainDispatch = Readonly<{
  dispatchChain(vk: VirtualKeyWithScopes): Promise<GatewayKeyDispatchChain>;
}>;

type KeyReads = Pick<
  VirtualKeyService,
  "findByIdsInternal" | "findRefsForProjectInternal" | "findOpsRowsByIdsInternal"
>;

export class GatewayKeyChainReadService {
  private constructor(
    private readonly virtualKeys: KeyReads,
    private readonly dispatch: GatewayKeyChainDispatch,
  ) {}

  static create(input: {
    virtualKeys: KeyReads;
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

  /** The keys among these ids in any organization, oldest first; a missing id is left out. */
  async findVirtualKeyOpsFacts(input: {
    ids: readonly string[];
  }): Promise<GatewayVirtualKeyOpsFacts[]> {
    const rows = await this.virtualKeys.findOpsRowsByIdsInternal({ ids: [...new Set(input.ids)] });
    return rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.epochMilliseconds,
      revokedAt: row.revokedAt?.epochMilliseconds ?? null,
      disabledAt: row.disabledAt?.epochMilliseconds ?? null,
      scopes: row.scopes.map(({ scopeType, scopeId }) => ({ scopeType, scopeId })),
    }));
  }
}
