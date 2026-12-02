/**
 * The server half of `bannedEmailDomains.*` (ADR-210): the Ops page's list, ban and unban. The
 * door asks the platform permission and hides the surface from everyone else; each mutation keeps
 * the generic audit row.
 */
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import {
  OrganizationApi,
  organizationBannedEmailDomainsTrpc,
} from "@langwatch/organization-contract";

const OPERATOR = { at: "platform", refusal: "hidden" } as const;

export const bannedEmailDomainsTrpcTransport: TrpcRouterDeclaration<
  OrganizationApi,
  typeof organizationBannedEmailDomainsTrpc
> = defineTrpcRouter(OrganizationApi, organizationBannedEmailDomainsTrpc)
  .procedure("find")
  .withPermission("ops:view", OPERATOR)
  .handle(({ app }) => app.findBannedEmailDomains())

  .procedure("ban")
  .withPermission("ops:manage", OPERATOR)
  .handle(({ app, input, actor }) =>
    app.banEmailDomains({
      domains: [input.domain],
      reason: input.reason ?? null,
      by: { kind: "operator", userId: actor.id },
    }),
  )

  .procedure("unban")
  .withPermission("ops:manage", OPERATOR)
  .handle(async ({ app, input }) => {
    await app.unbanEmailDomain({ domain: input.domain });
    return { ok: true } as const;
  })
  .build();
