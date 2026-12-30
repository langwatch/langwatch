import { describe, expect, it } from "vitest";

import { routeOf } from "../app.tsx";

describe("routeOf", () => {
  it("reads the landing page, a tenant's page and the account picker off the address", () => {
    expect(routeOf({ pathname: "/", search: "" })).toEqual({ page: "landing" });
    expect(routeOf({ pathname: "/t/3", search: "" })).toEqual({ page: "tenant", tenantId: 3 });
    expect(routeOf({ pathname: "/t/3/", search: "" })).toEqual({ page: "tenant", tenantId: 3 });
    expect(routeOf({ pathname: "/t/2/oauth/authorize", search: "?client_id=c&state=s" })).toEqual({
      page: "sign-in",
      tenantId: 2,
      query: "client_id=c&state=s",
    });
  });

  it("reads a social provider's authorize page as the picker, naming the provider", () => {
    expect(
      routeOf({ pathname: "/t/1/social/github/login/oauth/authorize", search: "?client_id=c" }),
    ).toEqual({ page: "sign-in", tenantId: 1, query: "client_id=c&social=github" });
    expect(
      routeOf({ pathname: "/t/1/social/claude/oauth/authorize", search: "?client_id=c" }),
    ).toEqual({ page: "sign-in", tenantId: 1, query: "client_id=c&social=claude" });
  });

  it("reads a SAML request's SSO page as the picker, marking it SAML", () => {
    expect(routeOf({ pathname: "/t/3/saml/sso", search: "?SAMLRequest=abc&RelayState=r" })).toEqual(
      { page: "sign-in", tenantId: 3, query: "SAMLRequest=abc&RelayState=r&saml=1" },
    );
  });

  it("answers not-found for anything else", () => {
    expect(routeOf({ pathname: "/t/x/", search: "" })).toEqual({ page: "not-found" });
    expect(routeOf({ pathname: "/nothing", search: "" })).toEqual({ page: "not-found" });
  });
});
