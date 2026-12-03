/**
 * @vitest-environment node
 * The banned domain procedures behind a real tRPC host and door: a person without the platform
 * permission is refused before any handler runs, and a platform operator passes.
 * @see ../../../../specs/banned-email-domains.feature
 */
import type { Authorize } from "@langwatch/api/access";
import { SessionReader } from "@langwatch/api/hosting";
import { composeTrpcRouters, TrpcHost } from "@langwatch/api/trpc";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { describe, expect, it } from "vitest";

import { bannedEmailDomainsTrpcTransport } from "../banned-email-domains.trpc.ts";

/** Who holds which platform permission, as authorization would answer the door. */
const HELD: Record<string, readonly string[]> = {
  user_operator: ["ops:view", "ops:manage"],
  user_viewer: ["ops:view"],
  user_member: [],
};

function served({ userId }: { userId: string }) {
  const handled: string[] = [];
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
  trpc.mount(composeTrpcRouters("bannedEmailDomains", [bannedEmailDomainsTrpcTransport]), () =>
    createApiFixture<OrganizationApi>({
      findBannedEmailDomains: async () => {
        handled.push("find");
        return [];
      },
      banEmailDomains: async () => {
        handled.push("ban");
        return [];
      },
      unbanEmailDomain: async () => {
        handled.push("unban");
      },
    }),
  );

  const call = async (procedure: "find" | "ban" | "unban") => {
    const path = `${TrpcHost.path}/bannedEmailDomains.${procedure}`;
    const request =
      procedure === "find"
        ? new Request(`http://api.test${path}`)
        : new Request(`http://api.test${path}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ domain: "spam-one.example" }),
          });
    const response = await fetchRequestHandler({
      endpoint: TrpcHost.path,
      req: request,
      router: trpc.router,
      createContext: () => trpc.context({ request }),
    });
    const body = (await response.json()) as { error?: { data?: { code?: string } } };
    return body.error?.data?.code ?? "OK";
  };

  return { call, handled };
}

describe("the banned email domain procedures behind the tRPC door", () => {
  describe("when a member without a platform permission calls them", () => {
    /** @scenario "The banned domain procedures declare their platform permission" */
    it("refuses list, ban and unban as not found, and runs no handler", async () => {
      const { call, handled } = served({ userId: "user_member" });

      for (const procedure of ["find", "ban", "unban"] as const) {
        await expect(call(procedure), procedure).resolves.toBe("NOT_FOUND");
      }
      expect(handled).toEqual([]);
    });
  });

  describe("when a viewer holds ops:view only", () => {
    it("lists, and is refused ban and unban", async () => {
      const { call, handled } = served({ userId: "user_viewer" });

      await expect(call("find")).resolves.toBe("OK");
      await expect(call("ban")).resolves.toBe("NOT_FOUND");
      await expect(call("unban")).resolves.toBe("NOT_FOUND");
      expect(handled).toEqual(["find"]);
    });
  });

  describe("when a platform operator calls them", () => {
    it("lists, bans and unbans", async () => {
      const { call, handled } = served({ userId: "user_operator" });

      for (const procedure of ["find", "ban", "unban"] as const) {
        await expect(call(procedure), procedure).resolves.toBe("OK");
      }
      expect(handled).toEqual(["find", "ban", "unban"]);
    });
  });
});
