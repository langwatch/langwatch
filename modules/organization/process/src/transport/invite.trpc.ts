/** The server half of `invite.*`: an administrator's, except accepting one. */

import {
  callerAddressContext,
  defineTrpcRouter,
  type TrpcRouterDeclaration,
} from "@langwatch/api/trpc";
import { inviteTrpc, OrganizationApi } from "@langwatch/organization-contract";

import {
  BEFORE_MEMBERSHIP,
  callerOf,
  customRoleGate,
  organizationSessionPersonContext,
} from "./organization.trpc.ts";

export const inviteTrpcTransport: TrpcRouterDeclaration<OrganizationApi, typeof inviteTrpc> =
  defineTrpcRouter(OrganizationApi, inviteTrpc)
    /**
     * Lenient, as the invite form has always done: an ungrantable team
     * assignment is dropped and the rest are still created, rather than losing
     * a hand-typed batch. `organization-management.rest.ts` asks for `strict`.
     */
    .procedure("createInvites")
    .withEntitlement("enterprise", customRoleGate)
    .withMiddlewareContext(organizationSessionPersonContext, callerAddressContext)
    .withPermission("organization:manage")
    .handle(({ app, input, actor }, person, callerAddress) => {
      const { captchaToken, ...invitations } = input;
      return app.createInvitations(
        {
          ...invitations,
          validation: "lenient",
          humanCheck: { token: captchaToken, callerAddress },
        },
        callerOf(actor, person),
      );
    })

    /**
     * Asked before a seat is bought for these invitations, so an address that already
     * belongs to a member is refused before anything is charged.
     */
    .procedure("checkInvites")
    .withMiddlewareContext(organizationSessionPersonContext)
    .withPermission("organization:manage")
    .handle(({ app, input, actor }, person) =>
      app.checkInvitesWithinCaller(
        {
          organizationId: input.organizationId,
          invites: input.invites.map(({ email, role }) => ({ email, role, teamIds: "" })),
        },
        callerOf(actor, person),
      ),
    )

    .procedure("deleteInvite")
    .withPermission("organization:manage")
    .handle(async ({ app, input }) => {
      await app.revokeInvitation(input);
    })

    .procedure("resendInvite")
    .withPermission("organization:manage")
    .handle(({ app, input }) => app.resendInvitation(input))

    /**
     * Pending invitations expose admin intent - who is being added, with what
     * role, to which teams - so this is a manage read rather than a view one.
     */
    .procedure("getOrganizationPendingInvites")
    .withPermission("organization:manage")
    .handle(({ app, input }) => app.listPendingInvitations(input))

    /** The seat checkout and the invitations that motivated it, as one act (C2 A). */
    .procedure("upgradeWithInvites")
    .withMiddlewareContext(organizationSessionPersonContext)
    .withPermission("organization:manage")
    .handle(({ app, input, actor }, person) =>
      app.createSeatCheckoutWithInvites(input, callerOf(actor, person)),
    )

    /** The invitee's own act: they hold the code and are not a member yet. */
    .procedure("acceptInvite")
    .withMiddlewareContext(organizationSessionPersonContext, callerAddressContext)
    .noPermission(BEFORE_MEMBERSHIP)
    .handle(({ app, input, actor }, person, callerAddress) =>
      app.acceptInvitation(
        {
          inviteCode: input.inviteCode,
          humanCheck: { token: input.captchaToken, callerAddress },
        },
        callerOf(actor, person),
      ),
    )

    /**
     * Answers for the session person's own proven addresses. The caller belongs
     * to no organization yet, which is the condition being reported.
     */
    .procedure("myPendingInvitation")
    .withMiddlewareContext(organizationSessionPersonContext)
    .noPermission(BEFORE_MEMBERSHIP)
    .handle(({ app, actor }, person) => app.getPendingInvitation(callerOf(actor, person)))

    /**
     * Verified addresses only, never the session's unproven one: the answer
     * carries the invitation code, the secret from the mail.
     */
    .procedure("pendingForMe")
    .withMiddlewareContext(organizationSessionPersonContext)
    .noPermission(BEFORE_MEMBERSHIP)
    .handle(({ app, actor }, person) =>
      app.listPendingInvitationsForCaller(callerOf(actor, person)),
    )
    .build();
