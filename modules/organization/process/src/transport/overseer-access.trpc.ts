/** The server half of `overseerAccess.*`: both procedures are the organization's admins' alone. */

import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import { OrganizationApi, overseerAccessTrpc } from "@langwatch/organization-contract";

import { callerOf, organizationSessionPersonContext } from "./organization.trpc.ts";

export const overseerAccessTrpcTransport: TrpcRouterDeclaration<
  OrganizationApi,
  typeof overseerAccessTrpc
> = defineTrpcRouter(OrganizationApi, overseerAccessTrpc)
  .procedure("status")
  .withPermission("organization:manage")
  .handle(({ app, input }) => app.getOverseerAccess({ organizationId: input.organizationId }))

  .procedure("request")
  .withMiddlewareContext(organizationSessionPersonContext)
  .withPermission("organization:manage")
  .handle(({ app, input, actor }, person) =>
    app.requestOverseerAccess(input, callerOf(actor, person)),
  )
  .build();
