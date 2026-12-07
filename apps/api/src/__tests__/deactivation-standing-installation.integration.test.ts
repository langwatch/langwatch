/**
 * @vitest-environment node
 * Deactivation through auth puts the person out of authz's standing before it returns, over the
 * api installed on memory stores with no worker folding any fact (ADR-210).
 * Spec: modules/auth/specs/retired-person-session.feature
 */
import { AuthApi } from "@langwatch/auth-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { bootApi } from "./api-installation.fixture.ts";

describe("the api process installation", () => {
  describe("when auth deactivates a person", () => {
    /** @scenario Deactivation puts the person out of standing before it returns */
    it("answers the person out of standing at once, with no fact folded", async () => {
      const { runtime } = await bootApi();

      try {
        const user = await runtime
          .service(UserApi)
          .create({ name: "Alice", email: "alice@example.test" });
        const { organization } = await runtime
          .service(OrganizationApi)
          .createForProvisioning({ name: "Standing" });
        const standing = () =>
          runtime.service(AuthzApi).getStanding({
            organizationId: organization.id,
            userId: user.id,
          });
        await expect(standing()).resolves.toMatchObject({ person: true });

        await runtime
          .service(AuthApi)
          .deactivateUser({ id: user.id, actor: { type: "system", id: null } });

        await expect(standing()).resolves.toMatchObject({ person: false });
      } finally {
        await runtime.stop();
      }
    });
  });
});
