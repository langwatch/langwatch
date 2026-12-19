/**
 * The Ops suspensions page. Every procedure asks `ops:manage` on the platform, which an
 * impersonated session never holds.
 * Spec: modules/account-suspension/specs/account-suspension.feature
 */
import {
  AccountSuspensionApi,
  accountSuspensionTrpc,
} from "@langwatch/account-suspension-contract";
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";

const OPERATOR = { at: "platform", refusal: "hidden" } as const;

export const accountSuspensionTrpcTransport: TrpcRouterDeclaration<
  AccountSuspensionApi,
  typeof accountSuspensionTrpc
> = defineTrpcRouter(AccountSuspensionApi, accountSuspensionTrpc)
  .procedure("overview")
  .withPermission("ops:manage", OPERATOR)
  .handle(({ app, actor }) => app.overview({ actor }))

  .procedure("preview")
  .withPermission("ops:manage", OPERATOR)
  .handle(({ app, actor, input }) => app.previewSuspension({ actor, ...input }))

  .procedure("decisionOptions")
  .withPermission("ops:manage", OPERATOR)
  .handle(({ app, actor, input }) => app.decisionOptions({ actor, ...input }))

  .procedure("decide")
  .withPermission("ops:manage", OPERATOR)
  .handle(({ app, actor, input }) => app.decide({ actor, ...input }))
  .build();
