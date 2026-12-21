// @vitest-environment jsdom
/**
 * Settings' Connect menu offers Claude only once Sign in with Claude's release flag answers on.
 * Spec: modules/auth/specs/sign-in-with-claude.feature
 */
import {
  UiHostServicesContextProvider,
  UiScope,
  UiHostServiceProvider,
  UiSession,
  type UiActiveScope,
  type UiActor,
  type UiHostServices,
} from "@langwatch/browser-host/capabilities";
import { UiFlagsService } from "@langwatch/browser-host/feature-flag";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../personal-workspace-api.ts", () => ({
  personalWorkspaceApi: { organization: { getScopeGraph: { useQuery: () => ({ data: [] }) } } },
}));

import { usePersonalWorkspaceHost } from "../../model/personal-workspace-host.ts";
import PersonalWorkspaceHostMount from "../personal-workspace-host-mount.tsx";

class ReaderSession extends UiSession {
  currentUser(): UiActor {
    return { id: "user-1", name: null, email: null, image: null };
  }

  hasPermission(): boolean {
    return false;
  }

  isSettled(): boolean {
    return true;
  }
}

class TestScope extends UiScope {
  activeScope(): UiActiveScope {
    return { organizationId: "org-1", projectId: "proj-1" };
  }
}

/** The flags service as it answers: Claude's flag on, off, or not answered yet. */
function renderWith(claudeFlag: boolean | undefined) {
  const capabilities: UiHostServices = {
    ...createUiHostServicesFromHost(
      { route: () => ({ params: {}, query: {} }), navigate: () => void 0 },
      new ReaderSession(),
    ),
    scope: new TestScope(),
  };
  const flags = {
    flag: (token: unknown) =>
      token === FrontendFlags.release_sign_in_with_claude ? claudeFlag : true,
  };
  function Harness({ children }: { children: ReactNode }) {
    return (
      <UiHostServicesContextProvider value={capabilities}>
        <UiHostServiceProvider value={new Map([[UiFlagsService.name, flags]])}>
          <PersonalWorkspaceHostMount>{children}</PersonalWorkspaceHostMount>
        </UiHostServiceProvider>
      </UiHostServicesContextProvider>
    );
  }
  render(<ClaudeReader />, { wrapper: Harness });
}

function ClaudeReader() {
  return (
    <span data-testid="offers-claude">
      {String(usePersonalWorkspaceHost().offersSignInWithClaude())}
    </span>
  );
}

describe("given the personal workspace host in settings", () => {
  /** @scenario "With the flag off, Settings does not offer Claude in the Connect menu" */
  it.each([
    { flag: true, offered: "true" },
    { flag: false, offered: "false" },
    { flag: undefined, offered: "false" },
  ])("offers Sign in with Claude: $offered when its flag answers $flag", ({ flag, offered }) => {
    renderWith(flag);

    expect(screen.getByTestId("offers-claude")).toHaveTextContent(offered);
  });
});
