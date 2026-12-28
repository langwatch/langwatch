/**
 * @vitest-environment jsdom
 * The screen that sends one person on to their provider draws Claude's button as any other's.
 * @see modules/auth/specs/sign-in-with-claude.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { RoutingDecision } from "@langwatch/identity-contract";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The deployment sets no Turnstile site key here: the provider challenge renders nothing.
vi.mock("../../../behavior/use-public-env.ts", () => ({ usePublicEnv: () => ({ data: {} }) }));

import { WithTestAuthHost } from "../../../testing.tsx";
import { RoutedToConnection } from "../identifier-first-sign-in.tsx";

afterEach(() => cleanup());

const routedTo = (id: string): RoutingDecision => ({
  outcome: "redirect_to_connection",
  connectionId: id,
  methodSet: [{ id, kind: "federated", connectionId: null }],
  reasonCode: "account_methods",
});

function continueButton(id: string): HTMLElement {
  renderWithDesignSystem(
    <WithTestAuthHost>
      <RoutedToConnection decision={routedTo(id)} onContinue={vi.fn()} autoStart={false} />
    </WithTestAuthHost>,
  );
  const button = screen.getByRole("button", { name: /^Continue with / });
  cleanup();
  return button;
}

describe("given a person routed on to one provider", () => {
  /** @scenario "Claude's rail button is drawn like Google's and GitHub's" */
  it("draws Claude's button as it draws Google's", () => {
    const google = continueButton("google");
    const claude = continueButton("claude");

    expect(claude.textContent).toBe("Continue with Claude");
    expect(claude.className).toBe(google.className);
  });
});
