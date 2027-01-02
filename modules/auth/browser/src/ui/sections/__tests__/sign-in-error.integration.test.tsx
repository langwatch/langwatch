import { signInErrorMayCross } from "@langwatch/auth-contract";
/**
 * @vitest-environment jsdom
 * Sign-in error UI; regression: federated logout on account collision
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UI_SIGN_OUT_PATH } from "../../../behavior/ui-session-client.ts";
import { WithTestAuthHost } from "../../../testing.tsx";
import ErrorScreen, { SignInError } from "../sign-in-error-screen.tsx";

function renderError(error: string, extra: Record<string, string> = {}) {
  return render(
    <MemoryRouter initialEntries={[`/auth/error?error=${error}`]}>
      <DesignSystemProvider forcedTheme="light">
        <WithTestAuthHost route={{ pathname: "/auth/error", query: { error, ...extra } }}>
          <SignInError error={error} />
        </WithTestAuthHost>
      </DesignSystemProvider>
    </MemoryRouter>,
  );
}

function CurrentPath() {
  return <span data-testid="current-path">{useLocation().pathname}</span>;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("<SignInError/>", () => {
  describe("when an account already exists under a different sign-in method", () => {
    it("shows the 'Account already exists' heading", () => {
      renderError("OAuthAccountNotLinked");
      expect(screen.getByText("Account already exists")).toBeTruthy();
    });

    /** @scenario "Recovery works the same when the org's required method is not yet known" */
    /** @scenario "Recovery signs the user out of the identity provider before trying again" */
    /** @scenario A blocked returning user is not trapped bouncing between the app and the IdP */
    it("recovers via a federated logout, not a bare bounce back to sign-in", () => {
      renderError("OAuthAccountNotLinked");
      const recovery = screen.getByRole("link", {
        name: /sign out.*try again/i,
      });
      expect(recovery.getAttribute("href")).toBe(UI_SIGN_OUT_PATH);
      // The old behaviour linked straight to /auth/signin, which re-auths the
      // still-live IdP session and re-triggers the same failure (the loop).
      expect(recovery.getAttribute("href")).not.toContain("/auth/signin");
    });

    /** @scenario "Recovery works the same when the org's required method is not yet known" */
    it("steers the user to sign out and use their original / SSO method", () => {
      renderError("OAuthAccountNotLinked");
      expect(screen.getByText(/already has an account/i)).toBeTruthy();
      expect(screen.getByText(/sign in the way you did before/i)).toBeTruthy();
      expect(screen.getByText(/single sign-on/i)).toBeTruthy();
    });
  });

  describe("when single sign-on meets a confirmed account on a domain the connection has not verified", () => {
    /** @scenario "A confirmed account on a domain the connection has not verified is refused with the missing proof named" */
    it("names the domain proof that is missing, not another sign-in method", () => {
      renderError("sso_domain_not_verified");

      expect(document.body.textContent).toMatch(/domain verification|verify the domain/i);
      expect(screen.queryByText("Account already exists")).toBeNull();
      expect(screen.queryByText(/method you used before/i)).toBeNull();
    });
  });

  describe("when the organization enforces SSO and the wrong method was used", () => {
    it("shows a friendly heading instead of the raw error code", () => {
      renderError("SSO_PROVIDER_NOT_ALLOWED");
      expect(screen.getByText(/use your organization's sign-in/i)).toBeTruthy();
      expect(screen.queryByText("SSO_PROVIDER_NOT_ALLOWED")).toBeNull();
    });

    it("recovers via a federated logout so the next attempt can pick SSO", () => {
      renderError("SSO_PROVIDER_NOT_ALLOWED");
      const recovery = screen.getByRole("link", {
        name: /sign out.*try again/i,
      });
      expect(recovery.getAttribute("href")).toBe(UI_SIGN_OUT_PATH);
    });

    /** @scenario "A person refused for using a social button is told who to ask if their company turns them away" */
    it("says who to ask when their company's sign-in turns them away", () => {
      renderError("SSO_PROVIDER_NOT_ALLOWED");
      expect(screen.getByText(/entering your\s+company email address/i)).toBeTruthy();
      expect(
        screen.getByText(
          "If your company's sign-in turns you away, your company may not have given you access to LangWatch yet. Ask your IT administrator to check.",
        ),
      ).toBeTruthy();
    });
  });

  describe("when an unsolicited single sign-on response meets a browser signed in as someone else", () => {
    /** @scenario "An unsolicited response for another person is refused while somebody is signed in" */
    it("asks the person to sign out, then sign in again from their identity provider", () => {
      renderError("signed_in_as_another_user");
      expect(
        screen.getByText(
          "You are already signed in as someone else. Sign out, then sign in again from your identity provider.",
        ),
      ).toBeTruthy();
      expect(screen.getByRole("link", { name: "Sign out" }).getAttribute("href")).toBe(
        UI_SIGN_OUT_PATH,
      );
    });
  });

  describe("when linking is refused due to a different email (settings flow)", () => {
    /** @scenario "Linking an account with a different email sends me back to Security and says what to do" */
    it("says what to do and goes back to Security, not the sign-in policy", () => {
      renderError("DIFFERENT_EMAIL_NOT_ALLOWED");
      expect(screen.getByText(/can't link this account/i)).toBeTruthy();
      expect(
        screen.getByText(
          "The account you picked uses a different email from your LangWatch address. Link an account that has your LangWatch address as a verified email, or add that address to it first.",
        ),
      ).toBeTruthy();
      const back = screen.getByRole("link", { name: "Back to Settings" });
      expect(back.getAttribute("href")).toBe("/settings/security");
      expect(screen.queryByRole("link", { name: /back to sign in/i })).toBeNull();
    });
  });
});

describe("given a link from Settings refused because another user holds the provider account", () => {
  /** @scenario "Linking a provider account that belongs to another LangWatch account says so and sends me back to Security" */
  it("says to disconnect it from the other account and goes back to Security", () => {
    renderError("account_already_linked_to_different_user");

    expect(screen.getByText("Already connected to another account")).toBeTruthy();
    expect(
      screen.getByText(
        "The account you picked is already connected to a different LangWatch account. Sign in to that LangWatch account and disconnect it in Settings > Security, or connect a different account here.",
      ),
    ).toBeTruthy();
    const back = screen.getByRole("link", { name: "Back to Settings" });
    expect(back.getAttribute("href")).toBe("/settings/security");
    expect(screen.queryByText("Account already exists")).toBeNull();
    expect(screen.queryByRole("link", { name: /sign out/i })).toBeNull();
  });
});

describe("given the user is on the 'account already exists' sign-in error page", () => {
  /** @scenario "The error page does not auto-redirect back to the identity provider" */
  /** @scenario A blocked returning user is not trapped bouncing between the app and the IdP */
  it("stays on the page, leaving the sign-out as a link they choose to follow", async () => {
    const pageBefore = window.location.pathname;
    render(
      <MemoryRouter initialEntries={["/auth/error?error=OAuthAccountNotLinked"]}>
        <DesignSystemProvider forcedTheme="light">
          <WithTestAuthHost
            route={{ pathname: "/auth/error", query: { error: "OAuthAccountNotLinked" } }}
          >
            <CurrentPath />
            <SignInError error="OAuthAccountNotLinked" />
          </WithTestAuthHost>
        </DesignSystemProvider>
      </MemoryRouter>,
    );

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(screen.getByText("Account already exists")).toBeTruthy();
    expect(screen.getByTestId("current-path").textContent).toBe("/auth/error");
    expect(window.location.pathname).toBe(pageBefore);
  });
});

describe("given somebody opens the sign-in error screen with a description of their own", () => {
  /** @scenario "A description supplied by the caller is never echoed" */
  it("shows neither the supplied description nor a supplied code", () => {
    const planted = "Your account was suspended. Call +1-555-0100 to restore it.";
    renderError("ACCOUNT_SEIZED_CONTACT_SUPPORT", { error_description: planted });

    expect(document.body.textContent).not.toContain("555-0100");
    expect(document.body.textContent).not.toContain("ACCOUNT_SEIZED_CONTACT_SUPPORT");
    expect(screen.getAllByText(/Something went wrong signing you in/i).length).toBeGreaterThan(0);
  });
});

describe("given a failure whose cause was withheld", () => {
  /** @scenario "An unhandled failure crosses as one generic code" */
  /** @scenario "The cause is written down where we can read it" */
  it("says something went wrong and shows the trace id to quote", () => {
    renderError("sign_in_failed", { trace: "trace_abc123" });

    expect(screen.getAllByText(/Something went wrong signing you in/i).length).toBeGreaterThan(0);
    expect(screen.getByTestId("sign-in-error-trace").textContent).toContain("trace_abc123");
  });

  it("shows no reference when there is none to show", () => {
    renderError("sign_in_failed");

    expect(screen.queryByTestId("sign-in-error-trace")).toBeNull();
  });
});

describe("given a sign-in refused because an unconfirmed account holds the address", () => {
  /** @scenario "The refusal reaches the sign-in screen with words the reader can act on" */
  it("crosses the boundary as itself and says how to get in", () => {
    expect(signInErrorMayCross("sso_existing_account_unconfirmed")).toBe(true);

    renderError("sso_existing_account_unconfirmed");

    expect(screen.getByText(/An account with this address already exists/i)).toBeTruthy();
    expect(screen.getByText(/Sign in the way you did before/i)).toBeTruthy();
    expect(screen.queryAllByText(/Something went wrong signing you in/i)).toHaveLength(0);
  });
});

describe("given a sign-in refused because the directory turned the member off", () => {
  /** @scenario "The deactivated refusal reaches the sign-in screen in plain words" */
  it("crosses as itself and tells them to ask an administrator", () => {
    expect(signInErrorMayCross("sso_member_deactivated")).toBe(true);

    renderError("sso_member_deactivated");

    expect(screen.getByText(/Your access has been turned off/i)).toBeTruthy();
    expect(screen.getByText(/Ask an administrator of your organization/i)).toBeTruthy();
    expect(screen.queryAllByText(/Something went wrong signing you in/i)).toHaveLength(0);
  });
});

describe("given a sign-in method refused until an administrator approves the link", () => {
  /** @scenario "A handled refusal crosses with its own code" */
  it("crosses as a stable code, so the screen stays put and offers a sign-out, not a bounce", () => {
    // Stable is what stops the five-second timer sending them back to the provider.
    expect(signInErrorMayCross("LINK_NEEDS_APPROVAL")).toBe(true);

    renderError("LINK_NEEDS_APPROVAL");

    expect(screen.getByText("This sign-in method needs approval")).toBeTruthy();
    expect(screen.getByText(/administrator in your organization can review/i)).toBeTruthy();
    const recovery = screen.getByRole("link", { name: /sign out.*try again/i });
    expect(recovery.getAttribute("href")).toBe(UI_SIGN_OUT_PATH);
    expect(screen.queryAllByText(/Something went wrong signing you in/i)).toHaveLength(0);
  });
});

describe("given one of the assertion refusals the boundary admits", () => {
  /** @scenario "A handled refusal crosses with its own code" */
  it("renders the words the registry holds for it, not the generic line", () => {
    renderError("sso_setup_address_mismatch");

    expect(screen.getByText("That sign-in came from a different address")).toBeTruthy();
    expect(screen.getByText(/only the person who registered it can test it/)).toBeTruthy();
    expect(screen.queryAllByText(/Something went wrong signing you in/i)).toHaveLength(0);
  });

  it.each([
    "sso_sign_in_refused",
    "sso_assertion_without_address",
    "sso_domain_not_verified",
    "sso_domain_proof_lapsed",
  ])("gives %s its own words", (code) => {
    renderError(code);

    expect(screen.queryAllByText(/Something went wrong signing you in/i)).toHaveLength(0);
  });

  it.each([
    ["identity_jit_disabled", "This workspace does not create accounts automatically"],
    ["identity_link_proposed", "An administrator needs to confirm this sign-in"],
  ])("tells a newcomer the arrival policy's answer for %s", (code, title) => {
    renderError(code);

    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.queryAllByText(/Something went wrong signing you in/i)).toHaveLength(0);
  });

  it("still refuses a registered code the boundary would not admit", () => {
    renderError("validation_error");

    expect(screen.getAllByText(/Something went wrong signing you in/i).length).toBeGreaterThan(0);
  });
});

describe("given a sign-in fails for a reason the person has to act on", () => {
  /** @scenario "The sign-in error screen is the same card as the door it came from" */
  it("draws the refusal on the auth card over the front door's ground, with no code shown", () => {
    const { container } = render(
      <MemoryRouter initialEntries={["/auth/error?error=OAuthAccountNotLinked"]}>
        <DesignSystemProvider forcedTheme="light">
          <WithTestAuthHost
            route={{ pathname: "/auth/error", query: { error: "OAuthAccountNotLinked" } }}
          >
            <ErrorScreen />
          </WithTestAuthHost>
        </DesignSystemProvider>
      </MemoryRouter>,
    );

    expect(container.querySelector("[data-auth-card]")).toBeTruthy();
    expect(screen.getByTestId("front-door-ambient")).toBeTruthy();
    expect(screen.getByText("Account already exists")).toBeTruthy();
    expect(screen.getByRole("link", { name: /sign out.*try again/i })).toBeTruthy();
    expect(document.body.textContent).not.toContain("OAuthAccountNotLinked");
  });
});

describe("given an identity provider that refused the person", () => {
  /** @scenario "A provider's access_denied refusal crosses and is logged as a warning" */
  /** @scenario "A refused person at an organization with seats free is told the provider refused" */
  it("says the company sign-in refused it, not LangWatch, and who to ask", () => {
    expect(signInErrorMayCross("access_denied")).toBe(true);

    renderError("access_denied", { idp: "okta", trace: "ref_1" });

    expect(screen.getByText("Sign-in was refused")).toBeTruthy();
    expect(
      screen.getByText(
        "Your company sign-in (Okta) refused this sign-in, not LangWatch. Ask your IT team to assign you the LangWatch app in Okta.",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("sign-in-error-trace").textContent).toBe("Reference: ref_1");
    expect(screen.queryAllByText(/Something went wrong signing you in/i)).toHaveLength(0);
  });

  /** @scenario "A provider of a kind we do not name is called the company's sign-in" */
  /** @scenario "A provider kind outside the allowlist is ignored" */
  it.each([undefined, "oidc", "saml", "Evil Corp"])(
    "calls it the company's sign-in for idp %s and echoes nothing",
    (idp) => {
      renderError("access_denied", idp === undefined ? {} : { idp });

      expect(
        screen.getByText(
          "Your company's sign-in refused this sign-in, not LangWatch. Ask your IT team to assign you the LangWatch app.",
        ),
      ).toBeTruthy();
      expect(document.body.textContent).not.toContain("Evil Corp");
    },
  );
});

describe("given a Claude sign-in that did not finish", () => {
  /** @scenario "Claude's access_denied says the sign-in didn't complete" */
  it("says it didn't complete, never that the person declined or their company refused", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("null")));
    renderError("claude_sign_in_incomplete", { trace: "ref_1" });

    expect(screen.getByText("Your Claude sign-in didn't complete")).toBeTruthy();
    expect(screen.getByTestId("claude-refusal").textContent).toContain("Claude Enterprise");
    expect(document.body.textContent).not.toMatch(/declined|IT team/);
    expect(await screen.findByRole("link", { name: "Sign in another way" })).toBeTruthy();
  });
});

describe("given a Claude address Claude did not vouch for", () => {
  /** @scenario "A sign-up from an address Claude did not vouch for is refused" */
  it("says Claude didn't confirm it and points at another way in", () => {
    expect(signInErrorMayCross("claude_address_unverified")).toBe(true);

    renderError("claude_address_unverified", {});

    expect(screen.getByText("Claude didn't confirm your email")).toBeTruthy();
    expect(screen.getByTestId("claude-refusal").textContent).toContain("another way");
  });
});

describe("given an organization that is out of seats for the refused person", () => {
  /** @scenario "A refused person the organization would hold for a seat sees the seat-limit screen first" */
  /** @scenario "The screen never names the organization or any person" */
  it("says the administrators were asked for a seat, naming nobody", () => {
    expect(signInErrorMayCross("seat_limit_reached")).toBe(true);

    renderError("seat_limit_reached", {
      trace: "ref_2",
      organization: "Acme Corp",
      admin: "Foo Bar",
      idp: "okta",
    });

    expect(screen.getByText("Waiting for a seat")).toBeTruthy();
    expect(
      screen.getByText(
        "Your organization is over its seat limits. Please contact an administrator to approve your access.",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("sign-in-error-trace").textContent).toBe("Reference: ref_2");
    expect(document.body.textContent).not.toMatch(/Acme Corp|Foo Bar|Okta/);
  });
});

describe("given a sign-in whose state no longer matches this browser", () => {
  /** @scenario "A sign-in that expired or started elsewhere crosses with its own code" */
  it("crosses as itself and offers to start again from the sign-in page", () => {
    expect(signInErrorMayCross("state_mismatch")).toBe(true);

    renderError("state_mismatch", { callbackUrl: "/dashboard" });

    expect(screen.getByText("Your sign-in expired")).toBeTruthy();
    expect(
      screen.getByText(
        "Your sign-in expired or was started in another tab or browser. Start again.",
      ),
    ).toBeTruthy();
    const restart = screen.getByRole("link", { name: /start again/i });
    expect(restart.getAttribute("href")).toBe("/auth/signin?callbackUrl=%2Fdashboard");
    expect(screen.queryAllByText(/Something went wrong signing you in/i)).toHaveLength(0);
  });
});

describe("given a first identity-provider sign-in refused as a disposable address", () => {
  /** @scenario "A first sign-in through an identity provider from a disposable address creates no account" */
  it("asks for a permanent email address, not the generic line", () => {
    renderError("auth_sign_up_disposable_email");

    expect(screen.getByText("Please use a permanent email address")).toBeTruthy();
    expect(screen.getByText(/disposable email services/)).toBeTruthy();
    expect(screen.queryAllByText(/Something went wrong signing you in/i)).toHaveLength(0);
  });
});

describe("given a sign-up the screening refused", () => {
  /** @scenario "The sign-in page tells a refused sign-up that sign-ups are closed" */
  it("says sign-ups are closed for now and gives no reason", () => {
    expect(signInErrorMayCross("auth_sign_up_closed")).toBe(true);

    renderError("auth_sign_up_closed");

    expect(screen.getByText("Sign-ups are closed for now")).toBeTruthy();
    expect(screen.getByText("No account was created.")).toBeTruthy();
    expect(screen.queryAllByText(/Something went wrong signing you in/i)).toHaveLength(0);
  });
});
