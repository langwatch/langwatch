/**
 * The Ops ceremony for the plus-address allowlist (ADR-221, decision 7). Both procedures ask
 * `ops:manage` on the platform, which an impersonated session never holds.
 * Spec: modules/ops/specs/plus-address-domain-signing.feature
 */
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import { OpsApi, opsPlusAddressDomainsTrpc } from "@langwatch/ops-contract";

const OPERATOR = { at: "platform", refusal: "hidden" } as const;

export const opsPlusAddressDomainsTrpcTransport: TrpcRouterDeclaration<
  OpsApi,
  typeof opsPlusAddressDomainsTrpc
> = defineTrpcRouter(OpsApi, opsPlusAddressDomainsTrpc)
  .procedure("options")
  .withPermission("ops:manage", OPERATOR)
  .handle(({ app, actor, input }) => app.plusAddressDomainOptions({ actor, ...input }))

  .procedure("decide")
  .withPermission("ops:manage", OPERATOR)
  .handle(({ app, actor, input }) => app.decidePlusAddressDomains({ actor, ...input }))
  .build();
