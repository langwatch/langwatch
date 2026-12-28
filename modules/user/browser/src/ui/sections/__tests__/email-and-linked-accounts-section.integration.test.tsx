/**
 * @vitest-environment jsdom
 *
 * Email address and linked accounts. Scoped with `within`, see the handoff.
 */

import { ClaudeMark } from "@langwatch/design-system/claude-mark";
import { ProviderMark } from "@langwatch/design-system/provider-mark";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { KeyRound } from "lucide-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { providerDisplayName } from "../../../model/sign-in-methods.ts";
import {
  fakePersonalWorkspaceHost,
  renderWithPersonalWorkspaceHost,
  FAKE_ORGANIZATION,
} from "../../../testing.tsx";
import { EmailAndLinkedAccountsSection } from "../email-and-linked-accounts-section.tsx";

const { state } = vi.hoisted(() => ({
  state: {
    authProvider: "auth0" as string | undefined,
    linkedAccounts: [] as { id: string; provider: string; providerAccountId: string }[],
    accountsLoading: false,
    /** What the server holds back; null is a read that failed. */
    heldBack: [] as string[] | null,
    identifiers: [] as Record<string, unknown>[],
  },
}));

const calls = vi.hoisted(() => ({
  unlinkAccount: vi.fn(),
  invalidateLinked: vi.fn(),
}));

vi.mock("../../../behavior/personal-workspace-api.ts", () => {
  const mutation = (run: (input: unknown) => unknown) => ({
    useMutation: () => ({
      isPending: false,
      mutateAsync: async (input: unknown) => run(input),
    }),
  });
  const api = {
    useUtils: () => ({
      user: {
        getLinkedAccounts: { invalidate: calls.invalidateLinked },
        hasPassword: { invalidate: vi.fn() },
      },
      identity: { myIdentifiers: { invalidate: vi.fn() } },
    }),
    identity: {
      myIdentifiers: {
        useQuery: () => ({ data: state.identifiers, isPending: false, error: null }),
      },
      myMethodsLastUsed: { useQuery: () => ({ data: undefined }) },
      addEmailIdentifier: mutation(() => ({ identifierId: "id-new" })),
      resendIdentifierConfirmation: mutation(() => ({ sent: true })),
      removeIdentifier: mutation(() => ({ removed: true })),
      completeVerification: mutation(() => ({ verified: true })),
    },
    auth: {
      unlinkAccount: mutation((input) => {
        calls.unlinkAccount(input);
        return { ok: true };
      }),
      myAddressConfirmation: {
        useQuery: () => ({
          data: { email: "carol@acme.example", confirmed: true, canSendConfirmation: true },
          isPending: false,
        }),
      },
      sendMyAddressConfirmation: mutation(() => ({ sent: true, identifierId: "id-own" })),
    },
    user: {
      getLinkedAccounts: {
        useQuery: () => ({ data: state.linkedAccounts, isLoading: state.accountsLoading }),
      },
      getHeldBackSignInMethods: {
        useQuery: () =>
          state.heldBack === null
            ? { data: undefined, isLoading: false, isError: true }
            : { data: { heldBack: state.heldBack }, isLoading: false, isError: false },
      },
    },
  };
  return { personalWorkspaceApi: api, api };
});

beforeEach(() => {
  state.authProvider = "auth0";
  state.linkedAccounts = [{ id: "acc-1", provider: "auth0", providerAccountId: "auth0|user-123" }];
  state.accountsLoading = false;
  state.heldBack = [];
  state.identifiers = [];
  calls.unlinkAccount.mockReset();
  calls.invalidateLinked.mockReset();
});

afterEach(() => cleanup());

/** What the detach guard says about one linked account, as the route would answer it. */
function verdict(overrides: Record<string, unknown> & { accountId: string }) {
  return {
    identifierId: `id-${overrides.accountId}`,
    provider: "oidc",
    value: `${overrides.accountId}@acme.example`,
    isPrimary: false,
    confirmed: true,
    resendable: false,
    removable: true,
    refusalCode: null,
    demotesFirst: false,
    ...overrides,
  };
}

function renderSection(options: Parameters<typeof fakePersonalWorkspaceHost>[0] = {}) {
  const host = fakePersonalWorkspaceHost({
    ...options,
    deployment: {
      isSaas: true,
      appBaseUrl: "https://app.langwatch.ai",
      passkeysEnabled: false,
      authProvider: state.authProvider,
      ...options.deployment,
    },
  });
  const view = renderWithPersonalWorkspaceHost(<EmailAndLinkedAccountsSection />, { host });
  return { host, scope: within(view.container) };
}

const DEPLOYMENT = { isSaas: true, appBaseUrl: "https://app.langwatch.ai", passkeysEnabled: false };

/** The section's title row: the heading and whatever sits beside it. */
function sectionHeader(scope: ReturnType<typeof within>) {
  return within(scope.getByRole("heading", { name: "Linked Accounts" }).parentElement!);
}

/** Opens the header's Connect menu and reads its items, top to bottom. */
async function openConnectMenu(scope: ReturnType<typeof within>) {
  await userEvent.click(sectionHeader(scope).getByRole("button", { name: "Connect" }));
  return screen.findAllByRole("menuitem");
}

describe("given the reader's own account", () => {
  describe("when the page renders", () => {
    /** @scenario "Email addresses and linked accounts sit under one heading" */
    it("lists the address and the linked providers under one heading", () => {
      const { scope } = renderSection();

      const section = scope.getByTestId("email-and-linked-accounts-section");
      expect(within(section).getByText("carol@acme.example")).toBeTruthy();
      expect(
        within(section).getByText(providerDisplayName("auth0", "auth0|user-123")),
      ).toBeTruthy();
    });
  });
});

/** The mark drawn at the head of a linked-account row, as markup. */
function rowMark(row: HTMLElement): string | undefined {
  return row.querySelector('[data-testid^="provider-mark-"]')?.innerHTML;
}

describe("given an account linked to several identity providers and a password", () => {
  const deployment = {
    ...DEPLOYMENT,
    authProvider: "google",
    federatedProviders: ["google", "github", "gitlab", "azure-ad", "claude"],
  };

  describe("when the page renders", () => {
    /** @scenario "Each linked account shows its identity provider's mark, and the key when it has none" */
    it("heads each provider's row with its own mark and the password's with the key", () => {
      state.linkedAccounts = [
        { id: "acc-1", provider: "google", providerAccountId: "g-1" },
        { id: "acc-2", provider: "github", providerAccountId: "gh-1" },
        { id: "acc-3", provider: "gitlab", providerAccountId: "gl-1" },
        { id: "acc-4", provider: "azure-ad", providerAccountId: "ms-1" },
        { id: "acc-5", provider: "claude", providerAccountId: "cl-1" },
        { id: "acc-6", provider: "microsoft", providerAccountId: "ms-2" },
        { id: "acc-7", provider: "auth0", providerAccountId: "windowslive|ms-3" },
        { id: "acc-8", provider: "credential", providerAccountId: "pw-1" },
      ];
      const markOf = (provider: string) =>
        renderWithDesignSystem(<ProviderMark provider={provider} />).container.querySelector(
          '[data-testid^="provider-mark-"]',
        )!.innerHTML;
      const expected = [
        "google",
        "github",
        "gitlab",
        "microsoft",
        "claude",
        "microsoft",
        "microsoft",
      ].map(markOf);
      const key = render(<KeyRound size={16} />).container.innerHTML;

      const { scope } = renderSection({ deployment });

      const marks = scope.getAllByTestId("linked-account-row").map(rowMark);
      expect(marks).toEqual([...expected, key]);
      expect(new Set(expected).size).toBe(5);
      expect(expected).not.toContain(key);
    });
  });

  describe("when the rows are named", () => {
    /** @scenario "Linked accounts are named the way each provider names itself" */
    it("reads GitHub, GitLab and Microsoft, not the title-cased ids", () => {
      state.linkedAccounts = [
        { id: "acc-1", provider: "github", providerAccountId: "gh-1" },
        { id: "acc-2", provider: "gitlab", providerAccountId: "gl-1" },
        { id: "acc-3", provider: "azure-ad", providerAccountId: "ms-1" },
      ];
      const { scope } = renderSection({ deployment });

      const names = scope.getAllByTestId("linked-account-row").map((row) => row.textContent);
      expect(names).toEqual(["GitHub", "GitLab", "Microsoft"]);
    });
  });
});

describe("given a deployment that offers several federated providers", () => {
  const deployment = {
    ...DEPLOYMENT,
    authProvider: "google",
    federatedProviders: ["google", "github", "gitlab", "azure-ad", "claude"],
  };

  describe("when the reader opens the Connect menu", () => {
    /** @scenario "The Connect menu lists only the configured providers not linked yet, in the sign-in rail's order" */
    it("lists only the providers not linked yet, in the rail's order", async () => {
      state.linkedAccounts = [{ id: "acc-1", provider: "google", providerAccountId: "g-1" }];
      const { scope } = renderSection({ deployment });

      const items = await openConnectMenu(scope);

      expect(items.map((item) => item.textContent)).toEqual([
        "GitHub",
        "GitLab",
        "Microsoft",
        "Claude",
      ]);
    });

    /** @scenario "Picking a provider from the Connect menu starts its link flow" */
    it("starts the picked provider's link flow", async () => {
      state.linkedAccounts = [];
      const { scope, host } = renderSection({
        deployment: {
          ...DEPLOYMENT,
          authProvider: "github",
          federatedProviders: ["github", "gitlab"],
        },
      });

      await openConnectMenu(scope);
      await userEvent.click(screen.getByRole("menuitem", { name: "GitLab" }));

      await waitFor(() => expect(host.recording.linkedProviders).toEqual(["gitlab"]));
    });
  });

  describe("when every offered provider is already linked", () => {
    /** @scenario "With nothing left to link, the Connect button is hidden" */
    it("hides the Connect button it showed while GitHub was unlinked", () => {
      const offered = { ...deployment, federatedProviders: ["google", "github"] };
      state.linkedAccounts = [{ id: "acc-1", provider: "google", providerAccountId: "g-1" }];
      expect(
        sectionHeader(renderSection({ deployment: offered }).scope).getByRole("button", {
          name: "Connect",
        }),
      ).toBeTruthy();
      cleanup();

      state.linkedAccounts = [
        { id: "acc-1", provider: "google", providerAccountId: "g-1" },
        { id: "acc-2", provider: "github", providerAccountId: "gh-1" },
      ];
      const { scope } = renderSection({ deployment: offered });

      expect(scope.getAllByTestId("linked-account-row")).toHaveLength(2);
      expect(scope.queryByRole("button", { name: "Connect" })).toBeNull();
    });
  });

  describe("when a provider is still unlinked", () => {
    /** @scenario 'Connecting a provider is offered only in the header, never beside "Add email address"' */
    it("offers it only in the header, leaving Add email address alone at the foot", () => {
      state.linkedAccounts = [{ id: "acc-1", provider: "google", providerAccountId: "g-1" }];
      const { scope } = renderSection({
        deployment: { ...deployment, federatedProviders: ["google", "github"] },
      });

      const footRow = scope.getByTestId("identifier-action-row");
      const listRow = scope.getByTestId("linked-account-row");
      expect(
        listRow.compareDocumentPosition(footRow) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(within(footRow).getByTestId("add-address")).toBeTruthy();
      expect(within(footRow).queryByRole("button", { name: /Connect/ })).toBeNull();
      expect(sectionHeader(scope).getByRole("button", { name: "Connect" })).toBeTruthy();
    });
  });

  describe("when the deployment lists no provider", () => {
    /** @scenario "A deployment with no federated providers offers no connect buttons" */
    it("offers no connect button", () => {
      const { scope } = renderSection({
        deployment: { ...DEPLOYMENT, authProvider: "auth0", federatedProviders: [] },
      });

      expect(scope.queryByRole("button", { name: /^Connect/ })).toBeNull();
    });
  });
});

describe("given a deployment that offers Sign in with Claude", () => {
  const deployment = {
    ...DEPLOYMENT,
    authProvider: "google",
    federatedProviders: ["google", "claude"],
  };

  describe("when Claude is not linked yet", () => {
    /** @scenario "Settings offers Claude in the Connect menu with Claude's mark" */
    it("lists Claude with its mark and links Claude when picked", async () => {
      state.linkedAccounts = [{ id: "acc-1", provider: "google", providerAccountId: "g-1" }];
      const { scope, host } = renderSection({ deployment });

      await openConnectMenu(scope);
      const claude = screen.getByRole("menuitem", { name: "Claude" });
      const mark = within(claude).getByTestId("provider-mark-claude");
      const designSystemMark = render(<ClaudeMark size="16px" />).container;
      expect(mark.innerHTML).toBe(designSystemMark.innerHTML);

      await userEvent.click(claude);

      await waitFor(() => expect(host.recording.linkedProviders).toEqual(["claude"]));
    });
  });

  describe("when the server says Sign in with Claude's release flag holds it back", () => {
    const mounted = { ...deployment, federatedProviders: ["google", "github", "claude"] };

    /** @scenario "With the flag off, Settings does not offer Claude in the Connect menu" */
    it("lists Google and GitHub and not Claude", async () => {
      state.linkedAccounts = [];
      state.heldBack = ["claude"];
      const { scope } = renderSection({ deployment: mounted });

      const items = await openConnectMenu(scope);

      expect(items.map((item) => item.textContent)).toEqual(["Google", "GitHub"]);
    });

    /** @scenario "With the flag off, Settings does not offer Claude in the Connect menu" */
    it("still shows a Claude account the reader already linked", () => {
      state.linkedAccounts = [
        { id: "acc-1", provider: "google", providerAccountId: "g-1" },
        { id: "acc-2", provider: "claude", providerAccountId: "pairwise-sub" },
      ];
      state.heldBack = ["claude"];
      const { scope } = renderSection({ deployment: mounted });

      const rows = scope.getAllByTestId("linked-account-row");
      expect(rows.map((row) => row.textContent)).toEqual(["Google", "Claude"]);
    });
    /** @scenario "With the flag off, Settings does not offer Claude in the Connect menu" */
    it("offers nothing to connect while the server cannot say what is held back", () => {
      state.linkedAccounts = [];
      state.heldBack = null;
      const { scope } = renderSection({ deployment: mounted });

      expect(scope.queryByTestId("connect-provider-menu")).toBeNull();
    });
  });

  describe("when Claude is already linked", () => {
    it("names it in the list and offers nothing more to connect", () => {
      state.linkedAccounts = [
        { id: "acc-1", provider: "google", providerAccountId: "g-1" },
        { id: "acc-2", provider: "claude", providerAccountId: "pairwise-sub" },
      ];
      const { scope } = renderSection({ deployment });

      expect(scope.getByText("Claude")).toBeTruthy();
      expect(scope.queryByRole("button", { name: "Connect" })).toBeNull();
    });
  });
});

describe("given a deployment that reports no identity provider", () => {
  describe("when the page renders", () => {
    it("still manages the addresses and offers no provider link", () => {
      state.authProvider = void 0;
      const { scope } = renderSection();

      expect(scope.getByTestId("add-address")).toBeTruthy();
      expect(scope.queryByRole("button", { name: "Connect" })).toBeNull();
    });
  });
});

describe("given an organization pinned to a single sign-on provider", () => {
  describe("when the page renders", () => {
    it("says why nothing more can be linked, and offers no connect button", () => {
      state.linkedAccounts = [{ id: "acc-1", provider: "auth0", providerAccountId: "okta|a" }];
      const { scope } = renderSection({
        organization: { ...FAKE_ORGANIZATION, ssoProvider: "okta" },
      });

      expect(scope.getByText(/company's SSO provider/i)).toBeTruthy();
      expect(scope.queryByRole("button", { name: "Connect" })).toBeNull();
    });
  });

  describe("when the reader asks to unlink the single sign-on method", () => {
    /** @scenario "A member of an organization that enforces single sign-on is told it comes back" */
    it("says signing in that way links it again, and allows the unlink", async () => {
      state.linkedAccounts = [{ id: "acc-1", provider: "auth0", providerAccountId: "okta|a" }];
      state.identifiers = [verdict({ accountId: "acc-1" })];
      const { scope } = renderSection({
        organization: { ...FAKE_ORGANIZATION, ssoProvider: "okta" },
      });

      await userEvent.click(scope.getByTestId("unlink-method"));

      const notice = await screen.findByTestId("unlink-relinks-on-sso");
      expect(notice.textContent).toMatch(/linked again/i);
      expect(screen.getByTestId("confirm-unlink-method")).toHaveProperty("disabled", false);
    });
  });
});

describe("given an organization with no single sign-on and two linked methods", () => {
  describe("when the reader asks to unlink one", () => {
    /** @scenario "Unlinking a single sign-on method asks first and says what stays" */
    /** @scenario "Removing a linked sign-in method re-reads the list" */
    it("names the ways in that stay and unlinks nothing until confirmed", async () => {
      state.linkedAccounts = [
        { id: "acc-1", provider: "auth0", providerAccountId: "okta|a" },
        { id: "acc-2", provider: "auth0", providerAccountId: "github|b" },
      ];
      state.identifiers = [
        verdict({ accountId: "acc-1", value: "sam@acme.example" }),
        verdict({ accountId: "acc-2", value: "sam@gmail.example" }),
      ];
      const { scope, host } = renderSection();

      await userEvent.click(scope.getAllByTestId("unlink-method")[0]!);

      const dialog = await screen.findByTestId("unlink-method-dialog");
      expect(dialog.textContent).toContain("sam@gmail.example");
      expect(calls.unlinkAccount).not.toHaveBeenCalled();

      await userEvent.click(screen.getByTestId("confirm-unlink-method"));

      await waitFor(() => expect(calls.unlinkAccount).toHaveBeenCalledWith({ accountId: "acc-1" }));
      expect(calls.invalidateLinked).toHaveBeenCalled();
      await waitFor(() =>
        expect(host.recording.successes).toContainEqual(
          expect.objectContaining({ title: "Sign-in method removed" }),
        ),
      );
    });

    /** @scenario "Unlinking a primary single sign-on method demotes it first" */
    it("says another way in becomes primary before it goes", async () => {
      state.linkedAccounts = [
        { id: "acc-1", provider: "auth0", providerAccountId: "okta|a" },
        { id: "acc-2", provider: "auth0", providerAccountId: "github|b" },
      ];
      state.identifiers = [
        verdict({ accountId: "acc-1", isPrimary: true, demotesFirst: true }),
        verdict({ accountId: "acc-2" }),
      ];
      const { scope } = renderSection();

      await userEvent.click(scope.getAllByTestId("unlink-method")[0]!);

      const dialog = await screen.findByTestId("unlink-method-dialog");
      expect(dialog.textContent).toMatch(/becomes primary first/i);
    });
  });

  describe("when the guard would refuse the only linked method", () => {
    /** @scenario "The only linked sign-in method stands its remove control down" */
    it("stands the control down before the click", () => {
      state.identifiers = [
        verdict({
          accountId: "acc-1",
          removable: false,
          refusalCode: "identity_detach_strands_user",
        }),
      ];
      const { scope } = renderSection();

      expect(scope.getByTestId("unlink-method")).toHaveProperty("disabled", true);
      expect(scope.queryByTestId("unlink-method-dialog")).toBeNull();
    });
  });

  describe("when the reader links another", () => {
    /** @scenario "Linking an additional sign-in method goes through the account-linking route" */
    it("asks the application to run the exchange for the configured provider", async () => {
      state.linkedAccounts = [{ id: "acc-1", provider: "auth0", providerAccountId: "okta|a" }];
      const { scope, host } = renderSection();

      await openConnectMenu(scope);
      await userEvent.click(screen.getByRole("menuitem", { name: "Single sign-on" }));

      await waitFor(() => expect(host.recording.linkedProviders).toEqual(["auth0"]));
    });
  });
});
