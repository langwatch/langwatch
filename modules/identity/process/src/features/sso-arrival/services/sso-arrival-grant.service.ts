import { SYSTEM_ACTORS } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";

/** The organization-wide grant an admitted seat is worth, under the identity of its admission. */
interface DefaultMembershipGrant {
  organizationId: string;
  userId: string;
  grantId: string;
  occurredAtMs: number;
  role: "MEMBER" | "VIEWER";
}

/** An admission retry re-emits the same fact, including its idempotency key. */
export async function grantDefaultMembership({
  authz,
  grant: { organizationId, userId, grantId, occurredAtMs, role },
}: {
  authz: Pick<AuthzApi, "attachBindings">;
  grant: DefaultMembershipGrant;
}): Promise<void> {
  await authz.attachBindings({
    organizationId,
    bindings: [
      {
        bindingId: grantId,
        principal: { userId },
        role,
        customRoleId: null,
        scopeType: "ORGANIZATION",
        scopeId: organizationId,
      },
    ],
    // The signup is the product acting on a domain rule, not an administrator granting access.
    caller: { type: "system" },
    actor: { type: "system", id: SYSTEM_ACTORS.ssoAutoJoin },
    onDuplicate: "skip",
    commandId: `sso-admission:${grantId}`,
    occurredAtMs,
    requireProjection: true,
  });
}
