/**
 * @vitest-environment node
 * The banned domain procedures behind a real tRPC host and door, over the real organization module
 * on its memory repositories: a person without the platform permission is refused before anything
 * changes, and a platform operator's ban is listed as theirs and lifted by unban.
 * @see ../../../../specs/banned-email-domains.feature
 */
import type { Authorize } from "@langwatch/api/access";
import { SessionReader } from "@langwatch/api/hosting";
import { composeTrpcRouters, TrpcHost } from "@langwatch/api/trpc";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { describe, expect, it } from "vitest";

import { organizationModuleSetup } from "../../app/__tests__/support/organization-module-setup.ts";
import { OrganizationModule } from "../../app/organization.app.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { bannedEmailDomainsTrpcTransport } from "../banned-email-domains.trpc.ts";

/** Who holds which platform permission, as authorization would answer the door. */
const HELD: Record<string, readonly string[]> = {
  user_operator: ["ops:view", "ops:manage"],
  user_viewer: ["ops:view"],
  user_member: [],
};

type Answer = { code: string; data: unknown };

async function served() {
  const memory = MemoryOrganizationDatabase.create();
  memory.users.set("user_operator", {
    id: "user_operator",
    name: "Olivia",
    email: "olivia@acme.example",
    deactivatedAt: null,
  });
  const organizations = await OrganizationModule.create(organizationModuleSetup({ memory }));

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
      composeTrpcRouters("bannedEmailDomains", [bannedEmailDomainsTrpcTransport]),
      () => organizations,
    );
    return async (procedure: "find" | "ban" | "unban", input?: object): Promise<Answer> => {
      const path = `http://api.test${TrpcHost.path}/bannedEmailDomains.${procedure}`;
      const request =
        procedure === "find"
          ? new Request(path)
          : new Request(path, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(input),
            });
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
  const listed = async () =>
    (await organizations.findBannedEmailDomains()).map(({ domain }) => domain);

  return { as, organizations, listed };
}

const SPAM = { domain: "spam-one.example", reason: "Sign-up wave" };

describe("the banned email domain procedures behind the tRPC door", () => {
  describe("when a member without a platform permission calls them", () => {
    /** @scenario "The banned domain procedures declare their platform permission" */
    it("refuses list, ban and unban as not found, and changes nothing", async () => {
      const { as, organizations, listed } = await served();
      await organizations.banEmailDomains({
        domains: ["kept.example"],
        reason: null,
        by: { kind: "operator", userId: "user_operator" },
      });
      const member = as("user_member");

      await expect(member("find")).resolves.toMatchObject({ code: "NOT_FOUND" });
      await expect(member("ban", SPAM)).resolves.toMatchObject({ code: "NOT_FOUND" });
      await expect(member("unban", { domain: "kept.example" })).resolves.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(listed()).resolves.toEqual(["kept.example"]);
    });
  });

  describe("when a viewer holds ops:view only", () => {
    it("lists, and is refused ban and unban", async () => {
      const { as, listed } = await served();
      const viewer = as("user_viewer");

      await expect(viewer("find")).resolves.toEqual({ code: "OK", data: [] });
      await expect(viewer("ban", SPAM)).resolves.toMatchObject({ code: "NOT_FOUND" });
      await expect(listed()).resolves.toEqual([]);
    });
  });

  describe("when a platform operator bans and unbans", () => {
    it("lists the ban as theirs, from the Ops screen, and unban lifts it", async () => {
      const { as } = await served();
      const operator = as("user_operator");

      await expect(operator("ban", SPAM)).resolves.toMatchObject({ code: "OK" });
      const found = await operator("find");
      expect(found.data).toMatchObject([
        {
          domain: "spam-one.example",
          reason: "Sign-up wave",
          bannedBy: { userId: "user_operator", email: "olivia@acme.example" },
          via: "ops",
          staffAccessRequestId: null,
        },
      ]);

      await expect(operator("unban", { domain: "spam-one.example" })).resolves.toMatchObject({
        code: "OK",
      });
      await expect(operator("find")).resolves.toEqual({ code: "OK", data: [] });
    });
  });
});
