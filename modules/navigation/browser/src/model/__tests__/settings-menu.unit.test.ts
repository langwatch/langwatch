/**
 * The settings menu's gates, now that it is a function of them. It arrived as a hook that made
 * six readings for itself, which is why it had no suite: every gate needed a running
 * application to move.
 */

import { describe, expect, it } from "vitest";

import {
  adminMenu,
  isSettingsMenuItemActive,
  isSettingsMenuItemActiveAmong,
  settingsMenu,
  type AdminMenuGates,
  type SettingsMenuGates,
} from "../settings-menu.ts";

const EVERYTHING_CLOSED: SettingsMenuGates = {
  hasPermission: () => false,
  hasOrganizationPermission: () => false,
  isSaaS: false,
  hasCloudOps: false,
  hosting: "self-hosted",
  enterprisePlan: "pending",
  isLiteMember: false,
  hasOpsAccess: false,
  isPlatformAdmin: false,
  braidsEnabled: false,
};

function hrefsIn(gates: Partial<SettingsMenuGates>): string[] {
  return settingsMenu({ ...EVERYTHING_CLOSED, ...gates }).flatMap((group) =>
    group.items.map((item) => item.href),
  );
}

describe("given a reader with no grants on a self-hosted deployment", () => {
  describe("when the menu is built", () => {
    it("opens with the reader's own Profile and Security pages", () => {
      const [first] = settingsMenu(EVERYTHING_CLOSED);
      expect(first?.id).toBe("settings-you");
      expect(first?.items.map((item) => item.href)).toEqual([
        "/settings/profile",
        "/settings/security",
      ]);
    });

    it("offers the license page rather than the subscription one", () => {
      expect(hrefsIn({})).toContain("/settings/license");
      expect(hrefsIn({})).not.toContain("/settings/subscription");
    });

    it("offers neither the operations nor its admin groups", () => {
      expect(adminMenu({ ...EVERYTHING_CLOSED, hasAgentAccess: false })).toEqual([]);
    });
  });
});

describe("given a self-hosted install", () => {
  describe("when the menu is built", () => {
    /** @scenario "The checkup page is listed beside License and Connect on a self-hosted install" */
    it("lists Checkup with License and Connect, and none of them on LangWatch Cloud", () => {
      const install = ["/settings/license", "/settings/connect", "/settings/checkup"];
      const selfHosted = hrefsIn({});
      expect(selfHosted.filter((href) => install.includes(href))).toEqual(install);
      expect(hrefsIn({ isSaaS: true }).filter((href) => install.includes(href))).toEqual([]);
    });

    /** @scenario "Authentication is offered unlocked on every plan" */
    it("offers Authentication unlocked whatever the plan says", () => {
      for (const enterprisePlan of ["pending", "locked", "included"] as const) {
        const authentication = settingsMenu({
          ...EVERYTHING_CLOSED,
          enterprisePlan,
          hasPermission: (p) => p === "sso:view",
        })
          .flatMap((group) => group.items)
          .find((item) => item.href === "/settings/authentication");
        expect(authentication).toBeDefined();
        expect(authentication?.isLocked).toBeUndefined();
      }
    });

    it("hides them from a lite member", () => {
      const install = ["/settings/license", "/settings/connect", "/settings/checkup"];
      expect(hrefsIn({ isLiteMember: true }).filter((href) => install.includes(href))).toEqual([]);
    });
  });
});

describe("given the hosted product", () => {
  describe("when the menu is built", () => {
    it("offers the subscription page rather than the license one", () => {
      expect(hrefsIn({ isSaaS: true })).toContain("/settings/subscription");
      expect(hrefsIn({ isSaaS: true })).not.toContain("/settings/license");
    });

    /** @scenario "A Lite Member finds the subscription page in the settings menu on the cloud" */
    it("offers the subscription page to a lite member too", () => {
      expect(hrefsIn({ isSaaS: true, isLiteMember: true })).toContain("/settings/subscription");
    });
  });
});

describe("given the private endpoints page", () => {
  describe("when the menu is built", () => {
    it("offers it to an organization manager on Cloud under Organization", () => {
      const organization = settingsMenu({
        ...EVERYTHING_CLOSED,
        isSaaS: true,
        hasOrganizationPermission: (p) => p === "organization:manage",
      }).find((group) => group.id === "settings-organization");
      expect(organization?.items.map((item) => item.href)).toContain("/settings/private-endpoints");
    });

    it("hides it without organization:manage, and from a lite member", () => {
      expect(hrefsIn({ isSaaS: true })).not.toContain("/settings/private-endpoints");
      expect(
        hrefsIn({
          isSaaS: true,
          isLiteMember: true,
          hasOrganizationPermission: (p) => p === "organization:manage",
        }),
      ).not.toContain("/settings/private-endpoints");
    });

    /** @scenario "The private endpoints settings page is offered on Cloud only" */
    it("hides it on a self-hosted deployment, where staff register no endpoints", () => {
      expect(
        hrefsIn({ isSaaS: false, hasOrganizationPermission: (p) => p === "organization:manage" }),
      ).not.toContain("/settings/private-endpoints");
    });
  });
});

describe("given a lite member", () => {
  describe("when the menu is built", () => {
    /**
     * The role that reads every settings page and writes none of them. It keeps
     * the pages it can act on and loses the ones that are somebody else's
     * account: keys, billing and the secret store.
     */
    it("loses the account pages a lite member cannot act on", () => {
      const hrefs = hrefsIn({ isLiteMember: true });
      expect(hrefs).not.toContain("/settings/api-keys");
      expect(hrefs).not.toContain("/settings/usage");
      expect(hrefs).not.toContain("/settings/secrets");
      expect(hrefs).not.toContain("/settings/topic-clustering");
    });

    it("keeps the pages that are not", () => {
      const hrefs = hrefsIn({ isLiteMember: true, hasPermission: () => true });
      expect(hrefs).toContain("/settings/profile");
      expect(hrefs).toContain("/settings/security");
      expect(hrefs).toContain("/settings/model-providers");
      expect(hrefs).not.toContain("/settings/authentication");
    });

    /** @scenario "Billing is not a seat" */
    it("offers the billing pages to a lite member who holds Billing", () => {
      const hrefs = hrefsIn({
        isLiteMember: true,
        isSaaS: true,
        hasPermission: (p) => p === "subscription:manage",
      });
      expect(hrefs).toContain("/settings/usage");
      expect(hrefs).toContain("/settings/subscription");
    });
  });
});

describe("given an enterprise plan", () => {
  describe("when the menu is built with the enterprise entries shown", () => {
    it("offers the enterprise access entries", () => {
      const hrefs = hrefsIn({ enterprisePlan: "included" });
      expect(hrefs).toContain("/settings/roles");
      expect(hrefs).not.toContain("/settings/role-bindings");
    });

    it("offers Users on every plan, in place of Members, Teams, Groups and SCIM", () => {
      for (const enterprisePlan of ["pending", "locked", "included"] as const) {
        const hrefs = hrefsIn({ enterprisePlan });
        expect(hrefs).toContain("/settings/directory");
        for (const old of [
          "/settings/members",
          "/settings/teams",
          "/settings/groups",
          "/settings/scim",
        ]) {
          expect(hrefs).not.toContain(old);
        }
      }
    });

    it("offers Authentication only to a reader who may see single sign-on", () => {
      expect(hrefsIn({ enterprisePlan: "included" })).not.toContain("/settings/authentication");
      expect(
        hrefsIn({ enterprisePlan: "included", hasPermission: (p) => p === "sso:view" }),
      ).toContain("/settings/authentication");
    });

    it("marks none of them locked", () => {
      const items = settingsMenu({
        ...EVERYTHING_CLOSED,
        hasPermission: () => true,
        enterprisePlan: "included",
      }).flatMap((group) => group.items);
      expect(items.filter((item) => item.isLocked)).toEqual([]);
    });

    it("still withholds the audit log without the grant that reads it", () => {
      expect(hrefsIn({ enterprisePlan: "included" })).not.toContain("/settings/audit-log");
      expect(
        hrefsIn({ enterprisePlan: "included", hasPermission: (p) => p === "auditLog:view" }),
      ).toContain("/settings/audit-log");
    });
  });
});

describe("given the People & access group", () => {
  function accessHrefsIn(gates: Partial<SettingsMenuGates>): string[] {
    const group = settingsMenu({ ...EVERYTHING_CLOSED, enterprisePlan: "included", ...gates }).find(
      (candidate) => candidate.id === "settings-access",
    );
    return group?.items.map((item) => item.href) ?? [];
  }

  describe("when the reader may manage the organization", () => {
    /** @scenario "Teams & projects has its own entry under Users" */
    it("offers Teams & projects right after Users, on the Users page's teams tab", () => {
      expect(
        accessHrefsIn({ hasOrganizationPermission: (p) => p === "organization:manage" }),
      ).toEqual(["/settings/directory", "/settings/directory?tab=teams", "/settings/roles"]);
    });

    /** @scenario "Teams & projects asks who may manage the organization the way its tab does" */
    it("follows the organization-wide answer, not the open project's", () => {
      expect(
        accessHrefsIn({
          hasPermission: () => false,
          hasOrganizationPermission: (p) => p === "organization:manage",
        }),
      ).toContain("/settings/directory?tab=teams");
      expect(
        accessHrefsIn({
          hasPermission: (p) => p === "organization:manage",
          hasOrganizationPermission: () => false,
        }),
      ).not.toContain("/settings/directory?tab=teams");
    });

    /** @scenario "Teams & projects has its own entry under Users" */
    it("lights Teams & projects alone on its tab and Users alone elsewhere on the page", () => {
      const items = settingsMenu({
        ...EVERYTHING_CLOSED,
        hasOrganizationPermission: (p) => p === "organization:manage",
      }).find((group) => group.id === "settings-access")!.items;
      const marked = (pathname: string, search: string) =>
        items
          .filter((item) =>
            isSettingsMenuItemActiveAmong({ item, siblings: items, pathname, search }),
          )
          .map((item) => item.label);

      expect(marked("/settings/directory", "?tab=teams")).toEqual(["Teams & projects"]);
      expect(marked("/settings/directory", "?tab=groups")).toEqual(["Users"]);
      expect(marked("/settings/directory", "")).toEqual(["Users"]);
      expect(marked("/settings/teams/platform", "")).toEqual(["Teams & projects"]);
    });
  });

  describe("when the reader may not manage the organization", () => {
    /** @scenario "Teams & projects is offered only to whoever may manage the organization" */
    it("offers no Teams & projects entry", () => {
      expect(accessHrefsIn({ hasPermission: (p) => p === "members:view" })).toEqual([
        "/settings/directory",
        "/settings/roles",
      ]);
    });

    /** @scenario "A team page lights Users for whoever may not manage the organization" */
    it("keeps Users lit on a team's own page", () => {
      const items = settingsMenu({
        ...EVERYTHING_CLOSED,
        hasPermission: (p) => p === "team:view",
      }).find((group) => group.id === "settings-access")!.items;

      expect(
        items
          .filter((item) =>
            isSettingsMenuItemActiveAmong({
              item,
              siblings: items,
              pathname: "/settings/teams/platform",
              search: "",
            }),
          )
          .map((item) => item.label),
      ).toEqual(["Users"]);
    });
  });
});

describe("given release_braids is off for the organisation", () => {
  describe("when the menu is built for an organisation admin on Enterprise", () => {
    const gates = {
      enterprisePlan: "included",
      hasPermission: () => true,
      hasOrganizationPermission: () => true,
      braidsEnabled: false,
    } as const;

    /** @scenario "With release_braids off the settings menu offers Braids only when braids exist" */
    it("offers no Braids entry while the organisation has no braids", () => {
      expect(hrefsIn({ ...gates, braidsEnabled: true })).toContain("/settings/braids");
      for (const href of ["/settings/braids", "/settings/organization-braids"]) {
        expect(hrefsIn({ ...gates, braidsPresent: false })).not.toContain(href);
      }
    });

    /** @scenario "With release_braids off the settings menu offers Braids only when braids exist" */
    it("offers the Braids entry once the organisation has a braid", () => {
      expect(hrefsIn({ ...gates, braidsPresent: true })).toContain("/settings/braids");
    });
  });
});

describe("given a plan that lacks Enterprise", () => {
  function lockedHrefsIn(gates: Partial<SettingsMenuGates>): string[] {
    return settingsMenu({
      ...EVERYTHING_CLOSED,
      enterprisePlan: "locked",
      braidsEnabled: true,
      ...gates,
    })
      .flatMap((group) => group.items)
      .filter((item) => item.isLocked)
      .map((item) => item.href);
  }

  describe("when the menu is built", () => {
    /** @scenario "A plan without Enterprise sees its entries locked" */
    it("offers the enterprise entries locked", () => {
      expect(
        lockedHrefsIn({ hasPermission: () => true, hasOrganizationPermission: () => true }),
      ).toEqual(["/settings/braids", "/settings/audit-log", "/settings/roles"]);
    });

    /** @scenario "A branded feature's entries wear its mark" */
    it("offers Braids once, under Project, marked as the braids feature", () => {
      const braids = settingsMenu({
        ...EVERYTHING_CLOSED,
        enterprisePlan: "locked",
        braidsEnabled: true,
        hasPermission: () => true,
        hasOrganizationPermission: () => true,
      })
        .flatMap((group) => group.items)
        .filter((item) => item.label === "Braids");
      expect(braids.map((item) => [item.href, item.feature])).toEqual([
        ["/settings/braids", "braids"],
      ]);
    });

    /** @scenario "The organization's braids page lights its Organization entry" */
    it("lights the Organization group's General entry on the organization's braids page", () => {
      const items = settingsMenu({
        ...EVERYTHING_CLOSED,
        enterprisePlan: "locked",
        braidsEnabled: true,
        hasPermission: () => true,
        hasOrganizationPermission: () => true,
      }).flatMap((group) => group.items);
      const lit = items.filter((item) =>
        isSettingsMenuItemActive({ item, pathname: "/settings/organization-braids" }),
      );
      expect(lit.map((item) => item.href)).toEqual(["/settings"]);
    });

    /** @scenario "A plan without Enterprise sees its entries locked" */
    it("still hides an entry the reader lacks the permission for", () => {
      expect(lockedHrefsIn({})).toEqual(["/settings/braids", "/settings/roles"]);
      expect(lockedHrefsIn({ hasPermission: (p) => p === "auditLog:view" })).toEqual([
        "/settings/braids",
        "/settings/audit-log",
        "/settings/roles",
      ]);
    });

    /** @scenario "Authentication is offered unlocked on every plan" */
    it("offers Authentication unlocked whatever the plan says", () => {
      for (const enterprisePlan of ["pending", "locked", "included"] as const) {
        const authentication = settingsMenu({
          ...EVERYTHING_CLOSED,
          enterprisePlan,
          hasPermission: (p) => p === "sso:view",
        })
          .flatMap((group) => group.items)
          .find((item) => item.href === "/settings/authentication");
        expect(authentication).toBeDefined();
        expect(authentication?.isLocked).toBeUndefined();
      }
    });

    /** @scenario "A Lite Member lists members" */
    it("keeps Roles & access for a lite member, read-only, and hides the audit log", () => {
      expect(lockedHrefsIn({ hasPermission: () => true, isLiteMember: true })).toEqual([
        "/settings/roles",
      ]);
    });
  });
});

describe("given an operator", () => {
  function adminHrefsIn(gates: Partial<SettingsMenuGates & AdminMenuGates>): string[] {
    return adminMenu({ ...EVERYTHING_CLOSED, hasAgentAccess: false, ...gates }).flatMap((group) =>
      group.items.map((item) => item.href),
    );
  }
  function adminGroupIdsIn(gates: Partial<SettingsMenuGates & AdminMenuGates>): string[] {
    return adminMenu({ ...EVERYTHING_CLOSED, hasAgentAccess: false, ...gates }).map(
      (group) => group.id,
    );
  }

  describe("when the Settings menu is built with operations access", () => {
    /** @scenario "Settings holds no operator groups" */
    it("offers no operations page: those live in the Admin console", () => {
      const everything = { hasOpsAccess: true, isPlatformAdmin: true, hasCloudOps: true };
      expect(hrefsIn(everything).filter((href) => href.startsWith("/ops"))).toEqual([]);
    });
  });

  describe("when the Admin menu is built with operations access", () => {
    /** The Admin menu is the ONLY place the operations pages are offered in this shell. */
    it("offers Health and Tools", () => {
      expect(adminGroupIdsIn({ hasOpsAccess: true })).toEqual(["admin-health", "admin-tools"]);
      expect(adminHrefsIn({ hasOpsAccess: true })).toContain("/ops/event-sourcing");
    });

    /** @scenario "Self-hosted installs do not offer the Feature Flags page" */
    it("offers Feature flags only where ops offers cloud ops", () => {
      expect(adminHrefsIn({ hasOpsAccess: true })).not.toContain("/ops/feature-flags");
      expect(adminHrefsIn({ hasOpsAccess: true, hasCloudOps: true })).toContain(
        "/ops/feature-flags",
      );
    });

    /** @scenario "The Agent access link shows only with cloud ops, the operator grant and the flag" */
    it("offers Agent access only to a cloud platform administrator with the flag on", () => {
      const gates = { hasOpsAccess: true, hasAgentAccess: true };
      expect(adminHrefsIn({ ...gates, hasCloudOps: true })).not.toContain("/ops/agents");
      expect(adminHrefsIn({ ...gates, isPlatformAdmin: true })).not.toContain("/ops/agents");
      expect(
        adminHrefsIn({
          hasOpsAccess: true,
          hasCloudOps: true,
          isPlatformAdmin: true,
          hasAgentAccess: false,
        }),
      ).not.toContain("/ops/agents");
      expect(adminHrefsIn({ ...gates, hasCloudOps: true, isPlatformAdmin: true })).toContain(
        "/ops/agents",
      );
    });

    /** @scenario "A developer's local stack offers the Feature Flags page" */
    it("offers Feature flags on a local development stack without cloud ops", () => {
      expect(adminHrefsIn({ hasOpsAccess: true, hosting: "local" })).toContain(
        "/ops/feature-flags",
      );
    });

    it("offers instance administration only to a platform administrator", () => {
      expect(adminGroupIdsIn({ hasOpsAccess: true })).not.toContain("admin-instance");
      expect(adminGroupIdsIn({ hasOpsAccess: true, isPlatformAdmin: true })).toContain(
        "admin-instance",
      );
      expect(adminHrefsIn({ hasOpsAccess: true, isPlatformAdmin: true })).toContain("/ops/users");
    });

    it("offers Cloud only to a platform administrator where ops offers cloud ops", () => {
      const admin = { hasOpsAccess: true, isPlatformAdmin: true };
      expect(adminGroupIdsIn(admin)).not.toContain("admin-cloud");
      expect(adminGroupIdsIn({ ...admin, isSaaS: true })).not.toContain("admin-cloud");
      expect(adminGroupIdsIn({ ...admin, hasCloudOps: true })).toContain("admin-cloud");
      expect(adminGroupIdsIn({ hasOpsAccess: true, hasCloudOps: true })).not.toContain(
        "admin-cloud",
      );
      expect(adminHrefsIn({ ...admin, hasCloudOps: true })).toContain("/ops/cloud/licenses");
    });

    it("gives every entry an icon no other entry wears", () => {
      const everything = { hasOpsAccess: true, isPlatformAdmin: true, hasCloudOps: true };
      const icons = adminMenu({
        ...EVERYTHING_CLOSED,
        hasAgentAccess: true,
        ...everything,
      }).flatMap((group) => group.items.map((item) => item.icon));
      expect(new Set(icons).size).toBe(icons.length);
    });
  });
});

describe("given every Settings entry", () => {
  it("gives every entry an icon no other entry wears", () => {
    const icons = settingsMenu({
      ...EVERYTHING_CLOSED,
      hasPermission: () => true,
      enterprisePlan: "included",
    }).flatMap((group) => group.items.map((item) => item.icon));
    expect(new Set(icons).size).toBe(icons.length);
  });
});

describe("given a member on LangWatch Cloud", () => {
  describe("when the menu is built", () => {
    /** @scenario "The settings menu names the two billing pages Usage and Plan & billing" */
    it("names the usage page Usage and the subscription page Plan & billing", () => {
      const items = settingsMenu({ ...EVERYTHING_CLOSED, isSaaS: true, hosting: "cloud" }).flatMap(
        (group) => group.items,
      );
      const labelOf = (href: string) => items.find((item) => item.href === href)?.label;

      expect(labelOf("/settings/usage")).toBe("Usage");
      expect(labelOf("/settings/subscription")).toBe("Plan & billing");
    });
  });
});

describe("given the settings menu's groups", () => {
  describe("when the menu is built", () => {
    /** @scenario The Project group sits between You and Organization */
    it("puts the plainly labelled Project group between You and Organization", () => {
      const groups = settingsMenu(EVERYTHING_CLOSED);

      expect(groups.slice(0, 3).map((group) => group.id)).toEqual([
        "settings-you",
        "settings-project",
        "settings-organization",
      ]);
      expect(groups[1]?.label).toBe("Project");
    });
  });

  describe("when the /settings address is open", () => {
    /** @scenario The settings address itself still opens the organization's settings */
    it("lights the Organization group's General entry and nothing else", () => {
      const items = settingsMenu(EVERYTHING_CLOSED).flatMap((group) =>
        group.items.map((item) => ({ ...item, group: group.id })),
      );
      const lit = items.filter((item) => isSettingsMenuItemActive({ item, pathname: "/settings" }));

      expect(lit.map(({ group, href }) => ({ group, href }))).toEqual([
        { group: "settings-organization", href: "/settings" },
      ]);
    });
  });
});
