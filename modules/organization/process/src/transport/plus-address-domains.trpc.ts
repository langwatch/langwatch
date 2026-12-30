/**
 * The server half of `plusAddressDomains.find` (ADR-221): the Ops section's list and whether the
 * rule is enforced here. The door asks the platform permission and hides the surface from
 * everyone else; changes arrive through the signed Ops door and staff access, never here.
 */
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import {
  OrganizationApi,
  organizationPlusAddressDomainsTrpc,
} from "@langwatch/organization-contract";

const OPERATOR = { at: "platform", refusal: "hidden" } as const;

export const plusAddressDomainsTrpcTransport: TrpcRouterDeclaration<
  OrganizationApi,
  typeof organizationPlusAddressDomainsTrpc
> = defineTrpcRouter(OrganizationApi, organizationPlusAddressDomainsTrpc)
  .procedure("find")
  .withPermission("ops:view", OPERATOR)
  .handle(({ app }) => app.findPlusAddressDomains())
  .build();
