// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Who may mint a SCIM token: never an impersonated member (F05), and a person needs braids:manage.
 *
 * @see enterprise/modules/scim/specs/scim.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { ScimTokenMintService } from "../scim-token-mint.service.ts";

describe("ScimTokenMintService.assertMayMint", () => {
  /** @scenario No SCIM token is minted while an operator acts as another member */
  it("No SCIM token is minted while an operator acts as another member", async () => {
    const findPermissionsBeyondCaller = vi.fn<AuthzApi["findPermissionsBeyondCaller"]>(
      async () => [],
    );
    const minting = ScimTokenMintService.create({ findPermissionsBeyondCaller });

    await expect(
      minting.assertMayMint({
        organizationId: "organization-1",
        by: { id: "member-1", impersonatorId: "operator-1" },
      }),
    ).rejects.toMatchObject({ code: "impersonation_cannot_mint_credential" });
    expect(findPermissionsBeyondCaller).not.toHaveBeenCalled();
  });

  /** @scenario An organization admin's API key may mint a SCIM token */
  it("asks an admin's key for every admin permission but braids:manage", async () => {
    const findPermissionsBeyondCaller = vi.fn<AuthzApi["findPermissionsBeyondCaller"]>(
      async () => [],
    );
    const minting = ScimTokenMintService.create(
      createApiFixture<Pick<AuthzApi, "findPermissionsBeyondCaller">>({
        findPermissionsBeyondCaller,
      }),
    );

    await minting.assertMayMint({
      organizationId: "organization-1",
      by: { id: "member-1", apiKeyId: "key-1" },
    });

    const asked = findPermissionsBeyondCaller.mock.calls[0]?.[0].permissions ?? [];
    expect(asked).toContain("organization:manage");
    expect(asked).not.toContain("braids:manage");
  });

  /** @scenario A person whose role lacks braids:manage cannot mint a SCIM token */
  it("refuses a person who holds every admin permission but braids:manage", async () => {
    const findPermissionsBeyondCaller = vi.fn<AuthzApi["findPermissionsBeyondCaller"]>(
      async ({ permissions }) => permissions.filter((p) => p === "braids:manage"),
    );
    const minting = ScimTokenMintService.create(
      createApiFixture<Pick<AuthzApi, "findPermissionsBeyondCaller">>({
        findPermissionsBeyondCaller,
      }),
    );

    await expect(
      minting.assertMayMint({ organizationId: "organization-1", by: { id: "member-1" } }),
    ).rejects.toMatchObject({
      code: "grant_exceeds_caller_permissions",
      meta: { missingPermissions: ["braids:manage"] },
    });
    expect(findPermissionsBeyondCaller.mock.calls[0]?.[0].caller).toEqual({
      type: "user",
      id: "member-1",
    });
  });
});
