import { describe, expect, it, vi } from "vitest";

import { selectingNewOrganization } from "../use-new-organization-request.ts";

const graph = [
  { id: "organization_old", slug: "old-co" },
  { id: "organization_new", slug: "new-co" },
];

describe("selectingNewOrganization", () => {
  /** @scenario The coding-agent track of a new organization lands in that organization */
  it("selects the new organization by slug on the home landing", async () => {
    await expect(
      selectingNewOrganization({
        landing: "/",
        organizationId: "organization_new",
        fetchScopeGraph: () => Promise.resolve(graph),
      }),
    ).resolves.toBe("/?org=new-co");
  });

  /** @scenario "Every landing opens in the organization just set up" */
  it.each([
    ["/gateway/models", "/gateway/models?org=new-co"],
    ["/gateway", "/gateway?org=new-co"],
    ["/governance", "/governance?org=new-co"],
    ["/coding-agents", "/coding-agents?org=new-co"],
    ["/acme-proj/traces", "/acme-proj/traces?org=new-co"],
  ])("selects the new organization on %s", async (landing, expected) => {
    await expect(
      selectingNewOrganization({
        landing,
        organizationId: "organization_new",
        fetchScopeGraph: () => Promise.resolve(graph),
      }),
    ).resolves.toBe(expected);
  });

  it("keeps a landing that already names the project", async () => {
    const fetchScopeGraph = vi.fn(() => Promise.resolve(graph));
    await expect(
      selectingNewOrganization({
        landing: "/onboarding/product?projectSlug=demo",
        organizationId: "organization_new",
        fetchScopeGraph,
      }),
    ).resolves.toBe("/onboarding/product?projectSlug=demo");
    expect(fetchScopeGraph).not.toHaveBeenCalled();
  });

  it("asks the graph again when the first read fails", async () => {
    let calls = 0;
    await expect(
      selectingNewOrganization({
        landing: "/",
        organizationId: "organization_new",
        fetchScopeGraph: () => {
          calls += 1;
          return calls === 1 ? Promise.reject(new Error("blip")) : Promise.resolve(graph);
        },
      }),
    ).resolves.toBe("/?org=new-co");
    expect(calls).toBe(2);
  });

  it("falls back to the plain landing when the graph cannot be read", async () => {
    await expect(
      selectingNewOrganization({
        landing: "/",
        organizationId: "organization_new",
        fetchScopeGraph: () => Promise.reject(new Error("offline")),
      }),
    ).resolves.toBe("/");
  });

  /** @scenario "Every landing opens in the organization just set up" */
  it("never opens the Models page in the remembered organization when the new one is not found", async () => {
    const fetchScopeGraph = vi.fn(() => Promise.resolve([graph[0]!]));
    await expect(
      selectingNewOrganization({
        landing: "/gateway/models",
        organizationId: "organization_new",
        fetchScopeGraph,
      }),
    ).resolves.toBe("/");
    expect(fetchScopeGraph).toHaveBeenCalledTimes(3);
  });
});
