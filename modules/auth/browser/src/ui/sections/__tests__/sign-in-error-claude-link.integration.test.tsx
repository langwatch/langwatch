/**
 * @vitest-environment jsdom
 * A refused Claude link lands on the error screen with a live session: its way on is Settings.
 * A file of its own because the session cache is module-level by design.
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WithTestAuthHost } from "../../../testing.tsx";
import { SignInError } from "../sign-in-error-screen.tsx";

const signedIn = {
  session: { id: "sess-1", userId: "user-1", token: "tok" },
  user: { id: "user-1", name: "Test User", email: "test@example.com", image: null },
};

beforeEach(() => {
  vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify(signedIn))));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderRefusal() {
  render(
    <MemoryRouter initialEntries={["/auth/error?error=claude_sign_in_incomplete"]}>
      <DesignSystemProvider forcedTheme="light">
        <WithTestAuthHost
          route={{ pathname: "/auth/error", query: { error: "claude_sign_in_incomplete" } }}
        >
          <SignInError error="claude_sign_in_incomplete" />
        </WithTestAuthHost>
      </DesignSystemProvider>
    </MemoryRouter>,
  );
}

describe("given a signed-in reader whose Claude link did not finish", () => {
  /** @scenario "A signed-in reader whose Claude link did not finish goes back to Settings" */
  // Runs first: the session cache is module-level, so a later test would find it answered.
  it("offers no way on until the session has answered", async () => {
    let answer: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    renderRefusal();

    expect(await screen.findByTestId("claude-refusal-wait")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Sign in another way" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Back to Settings" })).toBeNull();

    answer(new Response(JSON.stringify(signedIn)));
    expect(await screen.findByRole("link", { name: "Back to Settings" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Sign in another way" })).toBeNull();
  });

  /** @scenario "A signed-in reader whose Claude link did not finish goes back to Settings" */
  it("sends them back to Settings, not to the sign-in page", async () => {
    renderRefusal();

    const back = await screen.findByRole("link", { name: "Back to Settings" });
    expect(back.getAttribute("href")).toBe("/settings/security");
    expect(screen.queryByRole("link", { name: "Sign in another way" })).toBeNull();
  });
});
