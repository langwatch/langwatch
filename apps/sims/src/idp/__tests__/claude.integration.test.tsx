// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SignIn } from "../sign-in.tsx";
import { TenantPage } from "../tenant-page.tsx";
import { fakeSimulator, tenantOne } from "./fake-simulator.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const settings = { testing: false, testUsers: [], unverified: [], enterprise: [] };

describe("Sign in with Claude in the console", () => {
  /** @scenario "The console saves a tenant's Sign in with Claude cases from the Users tab" */
  it("saves the tenant's Claude cases from the users tab", async () => {
    const { sent } = fakeSimulator({
      routes: {
        "GET /api/t/1": { body: { ...tenantOne, claude: settings } },
        "POST /control/t/1/social/claude": { body: { ...settings, testing: true } },
      },
    });
    window.history.replaceState(null, "", "/t/1/#users");
    render(<TenantPage tenantId={1} />);
    await screen.findByText("Sign in with Claude");

    fireEvent.click(screen.getByLabelText(/App in testing/u));
    fireEvent.change(screen.getByLabelText("Test users"), {
      target: { value: "member@acme1.test" },
    });
    fireEvent.change(screen.getByLabelText("Unverified addresses"), {
      target: { value: "admin@acme1.test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() =>
      expect(sent.find((request) => request.method === "POST")?.body).toEqual({
        testing: true,
        testUsers: ["member@acme1.test"],
        unverified: ["admin@acme1.test"],
        enterprise: [],
      }),
    );
  });

  /** @scenario "The Claude account picker notes each person and offers to decline" */
  it("says what Claude will do with each person and offers to decline", async () => {
    const query = "client_id=c&social=claude";
    const decline = "/t/1/social/claude/oauth/authorize?client_id=c&cancel=1";
    fakeSimulator({
      routes: {
        [`GET /api/t/1/sign-in?${query}`]: {
          body: {
            tenantId: 1,
            domain: "acme1.test",
            refusal: null,
            provider: "claude",
            cancelHref: decline,
            users: [
              {
                name: "Ada Admin",
                email: "admin@acme1.test",
                href: "/x",
                note: "Enterprise-managed: refused",
              },
            ],
          },
        },
      },
    });
    render(<SignIn tenantId={1} query={query} />);

    expect(await screen.findByText(/Enterprise-managed: refused/u)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Decline" }).getAttribute("href")).toBe(decline);
  });
});
