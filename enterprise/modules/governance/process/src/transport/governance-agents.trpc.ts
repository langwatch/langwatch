// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/** The server half of `governanceAgents.*`: `governance:view` reads, `governance:manage` asks, as on main. */
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import { GovernanceRestApi, governanceAgentsTrpc } from "@langwatch/enterprise-governance-contract";

export const governanceAgentsTrpcTransport: TrpcRouterDeclaration<
  GovernanceRestApi,
  typeof governanceAgentsTrpc
> = defineTrpcRouter(GovernanceRestApi, governanceAgentsTrpc)
  .procedure("list")
  .withPermission("governance:view")
  .handle(({ app, input, actor }) =>
    app.governanceAgentsList({
      ...input,
      reader:
        actor.type === "user"
          ? { type: "user", id: actor.id, impersonatorId: actor.impersonatorId ?? null }
          : null,
    }),
  )

  .procedure("syncSources")
  .withPermission("governance:view")
  .handle(({ app, input }) => app.governanceAgentsSyncSources(input))

  .procedure("requestListing")
  .withPermission("governance:manage")
  .handle(({ app, input }) => app.governanceAgentsRequestListing(input))
  .build();
