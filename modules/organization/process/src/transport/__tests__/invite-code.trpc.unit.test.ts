/**
 * @vitest-environment node
 *
 * `invite.acceptInvite` refuses a malformed code at the mounted router.
 * Spec: specs/invitations.feature
 */
import {
  bindTrpcMiddlewareContext,
  callerAddressContext,
  createTrpcRuntime,
} from "@langwatch/api/trpc";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { initTRPC } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";

import { inviteTrpcTransport } from "../invite.trpc.ts";
import { organizationSessionPersonContext } from "../organization.trpc.ts";

type TestContext = { actor: { id: string } };

const acceptInvitation = vi.fn<OrganizationApi["acceptInvitation"]>();

const app = createApiFixture<OrganizationApi>({ acceptInvitation });
const trpc = initTRPC.context<TestContext>().create();
const router = createTrpcRuntime<TestContext>({
  root: trpc,
  procedure: trpc.procedure,
  members: trpcTestMembers<TestContext>(),
}).mount(inviteTrpcTransport, () => app, {
  middlewareContext: [
    bindTrpcMiddlewareContext(organizationSessionPersonContext, () => null),
    bindTrpcMiddlewareContext(callerAddressContext, () => null),
  ],
});
const caller = router.createCaller({ actor: { id: "user_ada" } });

describe("invite.acceptInvite on organization's router", () => {
  /** @scenario "An invitation code holding a control character is refused before any read" */
  it("refuses a zero byte as a bad request, accepting nothing", async () => {
    await expect(caller.acceptInvite({ inviteCode: "code\u0000" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(acceptInvitation).not.toHaveBeenCalled();
  });
});
