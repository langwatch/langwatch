import { describe, expect, it } from "vitest";

import { screeningProviderOf, signUpDoorOfPath } from "../sign-up-door.rules.ts";

describe("signUpDoorOfPath()", () => {
  it.each([
    ["/callback/google", "google"],
    ["/callback/github", "github"],
    ["/callback/gitlab", "social"],
    ["/oauth2/callback/okta", "social"],
    ["/sso/callback/ssoc_acme", "sso"],
    ["/sso/saml2/sp/acs/ssoc_acme", "sso"],
    ["/sign-up/email", "email"],
    [undefined, "social"],
  ] as const)("reads %s as the %s door", (path, door) => {
    expect(signUpDoorOfPath(path)).toBe(door);
  });
});

describe("screeningProviderOf()", () => {
  it("names Google, GitHub and a connection, and no other door", () => {
    expect(screeningProviderOf("google")).toBe("google");
    expect(screeningProviderOf("sso")).toBe("sso");
    expect(screeningProviderOf("social")).toBe("unnamed");
    expect(screeningProviderOf("email")).toBe("unnamed");
  });
});
