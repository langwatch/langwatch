/**
 * The server half of `signUpScreening.*` (ADR-219): the Ops users list's verdict tags and its
 * Accept. The door asks the platform permission and hides the surface from everyone else.
 * Spec: specs/auth/sign-up-screening.feature
 */
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import { OrganizationApi, organizationSignUpScreeningTrpc } from "@langwatch/organization-contract";

const OPERATOR = { at: "platform", refusal: "hidden" } as const;

export const signUpScreeningTrpcTransport: TrpcRouterDeclaration<
  OrganizationApi,
  typeof organizationSignUpScreeningTrpc
> = defineTrpcRouter(OrganizationApi, organizationSignUpScreeningTrpc)
  .procedure("reviews")
  .withPermission("ops:manage", OPERATOR)
  .handle(({ app, input }) => app.findSignUpReviews({ userIds: input.userIds }))

  .procedure("accept")
  .withPermission("ops:manage", OPERATOR)
  .handle(({ app, input, actor }) =>
    app.acceptSignUpReview({ userId: input.userId, operatorId: actor.id }),
  )
  .build();
