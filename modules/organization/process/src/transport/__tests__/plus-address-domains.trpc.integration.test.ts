/**
 * @vitest-environment node
 * The plus-address allowlist read behind a real tRPC host and door, over the real organization
 * module on its memory repositories: the platform permission is declared, and organization serves
 * no procedure that changes the list (the signed Ops door and staff access do, ADR-221).
 * @see ../../../../specs/plus-address-domains.feature
 */
import type { Authorize } from "@langwatch/api/access";
import { SessionReader } from "@langwatch/api/hosting";
import { composeTrpcRouters, TrpcHost } from "@langwatch/api/trpc";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { organizationPlusAddressDomainsTrpc } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { afterEach, describe, expect, it } from "vitest";

import { organizationModuleSetup } from "../../app/__tests__/support/organization-module-setup.ts";
import { bootUsers } from "../../app/__tests__/support/user-peer.ts";
import { OrganizationModule } from "../../app/organization.app.ts";
import { plusAddressDomainsTrpcTransport } from "../plus-address-domains.trpc.ts";

/** Who holds which platform permission, as authorization would answer the door. */
const HELD: Record<string, readonly string[]> = {
  viewer: ["ops:view"],
  member: [],
};

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

async function served() {
  const { users, stop } = await bootUsers();
  stops.push(stop);
  const operatorId = (await users.create({ name: "Olivia", email: "olivia@acme.example" })).id;
  const setup = organizationModuleSetup({
    users,
    licensing: createApiFixture<LicensingApi>(
      { isPlatformSsoLicensed: async () => true, getPlatformSsoLicence: async () => "licensed" },
      "LicensingApi",
    ),
  });
  // A licensed self-hosted installation that opted in: the rule, and so the list, applies.
  const organizations = await OrganizationModule.create({
    ...setup,
    config: { ...setup.config, signUp: { ...setup.config.signUp, restrictEmailAliases: true } },
  });

  const as = (userId: string) => {
    const trpc = TrpcHost.create({
      sessions: SessionReader.create({
        verify: async () => ({ userId, name: userId, email: `${userId}@acme.example` }),
      }),
      authz: createApiFixture<Authorize>({
        getPlatformDecision: async ({ userId: asked, permission }) => ({
          permitted: (HELD[asked] ?? []).includes(permission),
        }),
      }),
      entitlements: { holds: async () => true },
    });
    trpc.mount(
      composeTrpcRouters("plusAddressDomains", [plusAddressDomainsTrpcTransport]),
      () => organizations,
    );
    return async (): Promise<{ code: string; data: unknown }> => {
      const request = new Request(`http://api.test${TrpcHost.path}/plusAddressDomains.find`);
      const response = await fetchRequestHandler({
        endpoint: TrpcHost.path,
        req: request,
        router: trpc.router,
        createContext: () => trpc.context({ request }),
      });
      const body = (await response.json()) as {
        result?: { data?: unknown };
        error?: { data?: { code?: string } };
      };
      return { code: body.error?.data?.code ?? "OK", data: body.result?.data };
    };
  };

  return { as, organizations, operatorId };
}

describe("the plus-address allowlist read behind the tRPC door", () => {
  /** @scenario "The allowlist read declares its platform permission" */
  it("answers ops:view at the platform, hides itself from a member and declares no write", async () => {
    const { as, organizations, operatorId } = await served();
    await organizations.changePlusAddressDomains({
      change: "allow",
      domains: ["acme-labs.example"],
      reason: null,
      by: { kind: "operator", userId: operatorId, nonce: "n1" },
    });

    await expect(as("member")()).resolves.toMatchObject({ code: "NOT_FOUND" });
    await expect(as("viewer")()).resolves.toMatchObject({
      code: "OK",
      data: {
        enforced: true,
        domains: [
          {
            domain: "acme-labs.example",
            allowedBy: { userId: operatorId, email: "olivia@acme.example" },
            via: "ops",
          },
        ],
      },
    });
    expect(Object.keys(organizationPlusAddressDomainsTrpc.members)).toEqual(["find"]);
  });
});
