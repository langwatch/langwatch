/**
 * The server half of `langwatchModelsPlayground.*`: one paid run, asked by a member holding
 * models:call at the route's project, which a viewer never holds (ADR-273 decision 1).
 */
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import { GatewayApi, langwatchModelsPlaygroundTrpc } from "@langwatch/gateway-contract";

export const langwatchModelsPlaygroundTrpcTransport: TrpcRouterDeclaration<
  GatewayApi,
  typeof langwatchModelsPlaygroundTrpc
> = defineTrpcRouter(GatewayApi, langwatchModelsPlaygroundTrpc)
  .procedure("run")
  .spends()
  .withPermission("models:call")
  .handle(({ app, input }) => app.runLangwatchModelsPlayground(input))
  .build();
