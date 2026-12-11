/**
 * The server half of `gatewaySpendEvents.list`: a thin handler over
 * {@link GatewayApi.listSpendEventsPage}, which assembles the caller's page (another member's
 * personal keys left out) and flags it empty where no ClickHouse spend source exists.
 */
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import { GatewayApi, gatewaySpendEventTrpc } from "@langwatch/gateway-contract";

export const gatewaySpendEventTrpcTransport: TrpcRouterDeclaration<
  GatewayApi,
  typeof gatewaySpendEventTrpc
> = defineTrpcRouter(GatewayApi, gatewaySpendEventTrpc)
  .procedure("list")
  .withPermission("gatewayUsage:view")
  .handle(({ app, actor, input }) =>
    app.listSpendEventsPage({ ...input, reader: { kind: "member", userId: actor.id } }),
  )
  .build();
