import { describe, expect, it } from "vitest";

import {
  projectAddressRedirect,
  projectRedirectSubPath,
  refusedProjectSlug,
  type ProjectAddressInput,
} from "../project-address-redirect.ts";

/** A settled workspace that resolved the address to the project "mine". */
function address(overrides: Partial<ProjectAddressInput>): ProjectAddressInput {
  return {
    projectParam: "mine",
    projectSlugFromAddress: "mine",
    project: { slug: "mine" },
    isLoading: false,
    demoProjectSlug: void 0,
    pathname: "/mine/traces",
    search: "",
    ...overrides,
  };
}

const elsewhere = { projectParam: "billing-bot", projectSlugFromAddress: "billing-bot" };

describe("projectAddressRedirect", () => {
  describe("given an address naming a project the reader cannot open", () => {
    /** @scenario "An address naming a project I cannot open is refused, not swapped for mine" */
    it("stays, so the shell can refuse it", () => {
      expect(
        projectAddressRedirect(address({ ...elsewhere, pathname: "/billing-bot/traces/abc" })),
      ).toBeNull();
    });
  });

  describe("given the @project placeholder a mail or a doc link carries", () => {
    /** @scenario "An @project address opens the same page in my project" */
    it("puts the current project in its place, keeping the rest and the query", () => {
      const destination = projectAddressRedirect(
        address({
          projectParam: "@project",
          projectSlugFromAddress: "@project",
          pathname: "/@project/traces/abc",
          search: "?view=table",
        }),
      );

      expect(destination).toBe("/mine/traces/abc?view=table");
    });
  });

  describe("given a reserved word where the project belongs", () => {
    /** @scenario "A page name in the project's place opens that page in my project" */
    it("opens that page in the current project", () => {
      const destination = projectAddressRedirect(
        address({
          projectParam: "analytics",
          projectSlugFromAddress: void 0,
          pathname: "/analytics",
        }),
      );

      expect(destination).toBe("/mine/analytics");
    });
  });

  describe("given an address that already names the reader's project", () => {
    /** @scenario "An address naming my project stays where it is" */
    it("stays", () => {
      expect(projectAddressRedirect(address({}))).toBeNull();
      expect(refusedProjectSlug(address({}))).toBeUndefined();
    });
  });

  describe("given a workspace that has not settled", () => {
    /** @scenario "Nothing is redirected while the workspace is still resolving" */
    it("neither redirects nor refuses before it has the answer", () => {
      const resolving = address({ ...elsewhere, isLoading: true });
      expect(projectAddressRedirect({ ...resolving, projectParam: "@project" })).toBeNull();
      expect(refusedProjectSlug(resolving)).toBeUndefined();
    });
  });

  describe("given the deployment's shared demo project", () => {
    /** @scenario "The demo project address stays where it is" */
    it("stays on the demo slug and is never refused", () => {
      const demo = address({
        projectParam: "demo",
        projectSlugFromAddress: "demo",
        demoProjectSlug: "demo",
      });
      expect(projectAddressRedirect(demo)).toBeNull();
      expect(refusedProjectSlug(demo)).toBeUndefined();
    });
  });
});

describe("refusedProjectSlug", () => {
  describe("given an address naming a project the reader cannot open", () => {
    /** @scenario "An address naming a project I cannot open is refused, not swapped for mine" */
    it("names that project, whether the reader has another or none", () => {
      expect(refusedProjectSlug(address(elsewhere))).toBe("billing-bot");
      expect(refusedProjectSlug(address({ ...elsewhere, project: void 0 }))).toBe("billing-bot");
    });
  });

  describe("given a page name or the placeholder", () => {
    it("refuses neither", () => {
      expect(
        refusedProjectSlug(address({ projectParam: "analytics", projectSlugFromAddress: void 0 })),
      ).toBeUndefined();
      expect(
        refusedProjectSlug(
          address({ projectParam: "@project", projectSlugFromAddress: "@project" }),
        ),
      ).toBeUndefined();
    });
  });
});

describe("projectRedirectSubPath", () => {
  describe("given a project segment the router decoded", () => {
    /** @scenario "An @project address opens the same page in my project" */
    it("matches the encoded form the address keeps", () => {
      expect(projectRedirectSubPath({ pathname: "/a%20b/traces", oldProject: "a b" })).toBe(
        "/traces",
      );
    });
  });

  describe("given a path that only starts with the same letters", () => {
    it("keeps nothing rather than a torn segment", () => {
      expect(projectRedirectSubPath({ pathname: "/badger/traces", oldProject: "bad" })).toBe("");
    });
  });
});
