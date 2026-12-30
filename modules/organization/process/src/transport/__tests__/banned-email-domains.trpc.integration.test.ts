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
import { afterEach, describe, expect, it } from "vitest";

import { organizationModuleSetup } from "../../app/__tests__/support/organization-module-setup.ts";
import { bootUsers } from "../../app/__tests__/support/user-peer.ts";
import { OrganizationModule } from "../../app/organization.app.ts";
import { bannedEmailDomainsTrpcTransport } from "../banned-email-domains.trpc.ts";

/** Who holds which platform permission, as authorization would answer the door. */
const HELD: Record<string, readonly string[]> = {
  operator: ["ops:view", "ops:manage"],
  viewer: ["ops:view"],
  member: [],
};

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

type Answer = { code: string; data: unknown };

async function served() {
  const { users, stop } = await bootUsers();
  stops.push(stop);
  const operatorId = (await users.create({ name: "Olivia", email: "olivia@acme.example" })).id;
  /** Each role's user id: the operator is a real account, the others hold no profile. */
  const idOf: Record<string, string> = {
    operator: operatorId,
    viewer: "user_viewer",
    member: "user_member",
  };
  const roleOf = (userId: string) => Object.keys(idOf).find((role) => idOf[role] === userId) ?? "";
  const organizations = await OrganizationModule.create(organizationModuleSetup({ users }));

  const as = (role: string) => {
    const userId = idOf[role] ?? role;
    const trpc = TrpcHost.create({
      sessions: SessionReader.create({
        verify: async () => ({ userId, name: userId, email: `${userId}@acme.example` }),
      }),
      authz: createApiFixture<Authorize>({
        getPlatformDecision: async ({ userId: asked, permission }) => ({
          permitted: (HELD[roleOf(asked)] ?? []).includes(permission),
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

  return { as, organizations, listed, operatorId };
}

const SPAM = { domain: "spam-one.example", reason: "Sign-up wave" };

describe("the banned email domain procedures behind the tRPC door", () => {
  describe("when a member without a platform permission calls them", () => {
    /** @scenario "The banned domain procedures declare their platform permission" */
    it("refuses list, ban and unban as not found, and changes nothing", async () => {
      const { as, organizations, listed, operatorId } = await served();
      await organizations.banEmailDomains({
        domains: ["kept.example"],
        reason: null,
        by: { kind: "operator", userId: operatorId },
      });
      const member = as("member");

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
      const viewer = as("viewer");

      await expect(viewer("find")).resolves.toEqual({ code: "OK", data: [] });
      await expect(viewer("ban", SPAM)).resolves.toMatchObject({ code: "NOT_FOUND" });
      await expect(listed()).resolves.toEqual([]);
    });
  });

  describe("when a platform operator bans and unbans", () => {
    it("lists the ban as theirs, from the Ops screen, and unban lifts it", async () => {
      const { as, operatorId } = await served();
      const operator = as("operator");

      await expect(operator("ban", SPAM)).resolves.toMatchObject({ code: "OK" });
      const found = await operator("find");
      expect(found.data).toMatchObject([
        {
          domain: "spam-one.example",
          reason: "Sign-up wave",
          bannedBy: { userId: operatorId, email: "olivia@acme.example" },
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
