/**
 * @vitest-environment jsdom
 * Consolidates three platform suites onto the host harness. Core cases:
 * lookup prefix never shows secrets; minted token appears once then vanishes.
 * Specs: specs/api-keys/{unified-api-keys,scope-filter,project-key-rotation}.feature
 */

import { PERSONAL_KEY_FOR_QUERY_KEY } from "@langwatch/api-key-client";
import type * as scopeChipPickerModule from "@langwatch/design-system/scope-chip-picker";
import type * as scopeFilterModule from "@langwatch/design-system/scope-filter";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { API_KEY_SCOPE_QUERY_KEY } from "../../../model/api-key-host.ts";
import { FakeApiKeyHost, renderWithApiKeyHost } from "../../../testing.tsx";
import ApiKeysScreen from "../api-keys-screen.tsx";

const { state } = vi.hoisted(() => ({
  state: {
    keys: [] as Record<string, unknown>[],
    members: [] as Record<string, unknown>[],
    createToken: "sk-lw-mintedtokenvalue0001",
    rotateToken: "sk-lw-rotatedtokenvalue002",
    legacyKeys: [] as {
      projectId: string;
      projectName: string;
      projectSlug: string;
      isPersonal: boolean;
      lastUsedAt: string | null;
    }[],
    legacyKeysLoading: false,
    orgProjects: [{ id: "proj-1", name: "Web App", teamId: "team-1" }],
    legacyRevokeFails: false,
    createFails: false,
    myBindings: [] as Record<string, unknown>[] | undefined,
    myBindingsFail: false,
  },
}));

const mutations = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  revoke: vi.fn(),
  rotate: vi.fn(),
  revokeLegacy: vi.fn(),
  invalidateLegacy: vi.fn(),
}));

// The ceiling is the server's answer; faked here over the seeded bindings.
vi.mock("../../../behavior/lent-legacy-key-refusal-notice.tsx", () => ({
  LegacyKeyRefusalNotice: ({
    projectId,
    onCreateKey,
  }: {
    projectId: string;
    onCreateKey: () => void;
  }) => (
    <div data-testid="legacy-key-refusal-notice-asked" data-project-id={projectId}>
      <button type="button" onClick={onCreateKey}>
        Notice: create a personal key
      </button>
    </div>
  ),
}));

vi.mock("../../../behavior/use-grantable-permissions.ts", async () => {
  const { fakeGrantableHook } = await import("./support/fake-grantable.ts");
  return {
    useGrantablePermissions: fakeGrantableHook({
      bindings: () =>
        state.myBindings as { scopeType: string; scopeId: string; role: string }[] | undefined,
      projectTeams: { "proj-1": "team-1", "proj-2": "team-1" },
    }),
  };
});

vi.mock("../../../behavior/api-key-api.ts", () => ({
  apiKeyApi: {
    useUtils: () => ({
      apiKey: { list: { invalidate: vi.fn() } },
      organization: { getAll: { invalidate: vi.fn() } },
      project: { legacyKeys: { invalidate: mutations.invalidateLegacy } },
    }),
    apiKey: {
      list: { useQuery: () => ({ data: state.keys, isLoading: false }) },
      myBindings: {
        useQuery: () => ({
          data: state.myBindingsFail ? void 0 : state.myBindings,
          isLoading: false,
          isError: state.myBindingsFail,
        }),
      },
      orgProjects: {
        useQuery: () => ({
          data: state.orgProjects,
          isLoading: false,
        }),
      },
      orgTeams: {
        useQuery: () => ({ data: [{ id: "team-1", name: "Platform" }], isLoading: false }),
      },
      orgMembers: { useQuery: () => ({ data: state.members, isLoading: false }) },
      create: {
        useMutation: () => ({
          isPending: false,
          mutate: (
            input: unknown,
            handlers: { onSuccess: (r: unknown) => void; onError: (error: Error) => void },
          ) => {
            mutations.create(input);
            if (state.createFails) return handlers.onError(new Error("refused"));
            handlers.onSuccess({ token: state.createToken });
          },
        }),
      },
      update: {
        useMutation: () => ({
          isPending: false,
          mutate: (input: unknown, handlers: { onSuccess: () => void }) => {
            mutations.update(input);
            handlers.onSuccess();
          },
        }),
      },
      revoke: {
        useMutation: () => ({
          isPending: false,
          mutate: (input: unknown, handlers: { onSuccess: () => void }) => {
            mutations.revoke(input);
            handlers.onSuccess();
          },
        }),
      },
      rotate: {
        useMutation: () => ({
          isPending: false,
          mutate: (input: unknown, handlers: { onSuccess: (r: unknown) => void }) => {
            mutations.rotate(input);
            handlers.onSuccess({ token: state.rotateToken });
          },
        }),
      },
    },
    project: {
      getHasFirstMessage: { useQuery: () => ({ data: void 0 }) },
      legacyKeys: {
        useQuery: (_input: unknown, options?: { enabled?: boolean }) => ({
          data: options?.enabled ? state.legacyKeys : [],
          isLoading: state.legacyKeysLoading,
        }),
      },
      revokeProjectApiKey: {
        useMutation: () => ({
          isPending: false,
          mutate: (
            input: unknown,
            handlers: { onSuccess: () => void; onError: (error: Error) => void },
          ) => {
            mutations.revokeLegacy(input);
            if (state.legacyRevokeFails) handlers.onError(new Error("refused"));
            else {
              const revoked = input as { projectId: string };
              state.legacyKeys = state.legacyKeys.filter(
                (legacyKey) => legacyKey.projectId !== revoked.projectId,
              );
              handlers.onSuccess();
            }
          },
        }),
      },
    },
    organization: { getAll: { useQuery: () => ({ data: [] }) } },
  },
}));

// The picker and the filter are `@langwatch/design-system`'s and have their own
// suites; what this file is about is what the SCREEN does with the value they
// hand back, so the filter is replaced by buttons that call `onChange`.
vi.mock("@langwatch/design-system/scope-chip-picker", async () => {
  const actual = await vi.importActual<typeof scopeChipPickerModule>(
    "@langwatch/design-system/scope-chip-picker",
  );
  return {
    ...actual,
    // The create/edit drawers' own picker: two buttons, so a test can empty the
    // selection, which is the state the screen's restricted-key guard is about.
    ScopeChipPicker: ({ onChange }: { onChange: (next: unknown) => void }) => (
      <button data-testid="clear-scopes" onClick={() => onChange([])}>
        scopes
      </button>
    ),
  };
});

vi.mock("@langwatch/design-system/scope-filter", async () => {
  const actual = await vi.importActual<typeof scopeFilterModule>(
    "@langwatch/design-system/scope-filter",
  );
  return {
    ...actual,
    ScopeFilter: ({ onChange }: { onChange: (next: unknown) => void }) => (
      <div>
        <button
          data-testid="filter-all"
          aria-label="Show every scope"
          onClick={() => onChange({ kind: "all" })}
        />
        <button
          data-testid="filter-team-1"
          aria-label="Show team Platform"
          onClick={() =>
            onChange({
              kind: "specific",
              scopeType: "TEAM",
              scopeId: "team-1",
              name: "Platform",
            })
          }
        />
      </div>
    ),
  };
});

vi.mock("@langwatch/design-system/page-layout", () => ({
  PageLayout: {
    Header: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    Heading: ({ children }: { children?: ReactNode }) => <h1>{children}</h1>,
    HeaderButton: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
      <button onClick={onClick}>{children}</button>
    ),
  },
}));

function keyRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "key-1",
    lookupIdPrefix: "ab12c",
    name: "CI Pipeline",
    description: null,
    permissionMode: "all",
    userId: "user-1",
    userName: "Dev",
    userEmail: "dev@example.com",
    createdByUserId: "user-1",
    createdByUserName: "Dev",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    expiresAt: null,
    lastUsedAt: null,
    revokedAt: null,
    ingestSourceType: null,
    ingestionTemplateId: null,
    createdByDeviceLabel: null,
    grants: [
      {
        id: "rb-1",
        role: "ADMIN",
        customRoleId: null,
        customRoleName: null,
        customRolePermissions: null,
        scopeType: "TEAM",
        scopeId: "team-1",
        scopeName: "Platform",
      },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  state.keys = [];
  state.members = [];
  state.legacyKeys = [];
  state.legacyKeysLoading = false;
  state.orgProjects = [{ id: "proj-1", name: "Web App", teamId: "team-1" }];
  state.legacyRevokeFails = false;
  state.createFails = false;
  state.myBindings = [];
  state.myBindingsFail = false;
  mutations.create.mockClear();
  mutations.revoke.mockClear();
  mutations.rotate.mockClear();
  mutations.revokeLegacy.mockClear();
  mutations.invalidateLegacy.mockClear();
});

afterEach(() => cleanup());

describe("given the organization has an ingestion key and a regular key", () => {
  beforeEach(() => {
    state.keys = [
      keyRow(),
      keyRow({
        id: "key-2",
        name: "claude wrapper",
        lookupIdPrefix: "zz99y",
        ingestSourceType: "claude",
        createdByDeviceLabel: "Rogerio's MacBook Pro",
      }),
    ];
  });

  describe("when navigating to Settings > API Keys", () => {
    /** @scenario Ingestion keys render in their own labeled section */
    /** @scenario Ingestion key names the device session that minted it */
    it("renders the ingestion keys under their own heading, with the source tool and the device", () => {
      renderWithApiKeyHost(<ApiKeysScreen />);
      expect(screen.getByRole("heading", { name: "Ingestion keys" })).toBeInTheDocument();
      expect(screen.getByText("claude")).toBeInTheDocument();
      expect(screen.getByText("Rogerio's MacBook Pro")).toBeInTheDocument();
    });

    /** @scenario The page carries a single title and subtitle */
    it("titles the page once and never gives the regular table a heading of its own", () => {
      renderWithApiKeyHost(<ApiKeysScreen />);
      expect(screen.getByRole("heading", { name: "API keys" })).toBeInTheDocument();
      expect(screen.getAllByRole("heading")).toHaveLength(2);
    });

    /** @scenario Ingestion keys render in their own labeled section */
    it("offers no permissions or scope editor on an ingestion row, only revoke", () => {
      state.members = [{ id: "user-1", name: "Dev", email: "dev@example.com" }];
      renderWithApiKeyHost(<ApiKeysScreen />);
      expect(
        screen.getByRole("button", { name: "Actions for ingestion key claude wrapper" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Edit API key claude wrapper" })).toBeNull();
    });

    /** @scenario A key row offers Edit, Rotate and Revoke */
    it("offers Edit, Rotate and Revoke on a regular key row, and nothing else", async () => {
      const user = userEvent.setup();
      state.members = [{ id: "user-1", name: "Dev", email: "dev@example.com" }];
      renderWithApiKeyHost(<ApiKeysScreen />);

      await user.click(screen.getByRole("button", { name: "Actions for API key CI Pipeline" }));

      const actions = await screen.findAllByRole("menuitem");
      expect(actions.map((action) => action.textContent)).toEqual(["Edit", "Rotate", "Revoke"]);
    });

    /** @scenario Deep link opens the page on a specific key */
    it("carries the anchor id a deep link targets on every row", () => {
      const { container } = renderWithApiKeyHost(<ApiKeysScreen />);
      expect(container.querySelector("#api-key-key-1")).not.toBeNull();
      expect(container.querySelector("#api-key-key-2")).not.toBeNull();
    });

    /** @scenario A key row never renders its secret */
    it("shows a five-character lookup prefix and nothing that could be a token", () => {
      renderWithApiKeyHost(<ApiKeysScreen />);
      expect(screen.getByTitle("sk-lw-ab12c…")).toBeInTheDocument();
      expect(screen.getByTitle("ik-lw-zz99y…")).toBeInTheDocument();
    });
  });
});

describe("given the organization has only regular API keys", () => {
  /** @scenario No ingestion section when no ingestion keys exist */
  it("renders no ingestion heading at all", () => {
    state.keys = [keyRow()];
    renderWithApiKeyHost(<ApiKeysScreen />);
    expect(screen.queryByRole("heading", { name: "Ingestion keys" })).toBeNull();
  });
});

describe("given a key the reader owns", () => {
  beforeEach(() => {
    state.keys = [
      keyRow({
        description: "Deploys from CI",
        expiresAt: new Date("2027-01-01T00:00:00Z"),
        lastUsedAt: new Date("2026-06-01T00:00:00Z"),
      }),
    ];
    state.members = [{ id: "user-1", name: "Dev", email: "dev@example.com" }];
  });

  describe("when the reader clicks the key", () => {
    /** @scenario Clicking a key opens its details */
    it("opens its settings with the masked prefix and no secret", async () => {
      const user = userEvent.setup();
      renderWithApiKeyHost(<ApiKeysScreen />);

      await user.click(screen.getByRole("button", { name: "Open API key CI Pipeline" }));

      const details = await screen.findByTestId("api-key-details");
      for (const label of [
        "Secret key",
        "Owner",
        "Scope",
        "Permissions",
        "Expires",
        "Created",
        "Last used",
      ]) {
        expect(within(details).getByText(label)).toBeInTheDocument();
      }
      expect(within(details).getByText("Deploys from CI")).toBeInTheDocument();
      expect(within(details).getByText("dev@example.com")).toBeInTheDocument();
      expect(within(details).getByTitle("sk-lw-ab12c…")).toBeInTheDocument();
      expect(details.textContent).not.toContain(state.createToken);
      expect(details.textContent).not.toContain(state.rotateToken);
    });

    /** @scenario Clicking a key opens its details */
    it("lists what a restricted key may reach", async () => {
      state.keys = [
        keyRow({
          permissionMode: "restricted",
          grants: [
            {
              id: "rb-1",
              role: "CUSTOM",
              customRoleId: "role-1",
              customRoleName: null,
              customRolePermissions: ["traces:view"],
              scopeType: "PROJECT",
              scopeId: "proj-1",
              scopeName: "Web App",
            },
          ],
        }),
      ];
      const user = userEvent.setup();
      renderWithApiKeyHost(<ApiKeysScreen />);

      await user.click(screen.getByRole("button", { name: "Open API key CI Pipeline" }));

      const permissions = await screen.findByTestId("api-key-details-permissions");
      expect(permissions).toHaveTextContent("Traces: Read");
    });

    /** @scenario The details view offers Edit, Rotate and Revoke to whoever may change the key */
    it("offers Edit, Rotate and Revoke from the details", async () => {
      const user = userEvent.setup();
      renderWithApiKeyHost(<ApiKeysScreen />);

      await user.click(screen.getByRole("button", { name: "Open API key CI Pipeline" }));

      expect(await screen.findByTestId("api-key-details-edit")).toHaveTextContent("Edit");
      expect(screen.getByTestId("api-key-details-rotate")).toHaveTextContent("Rotate");
      expect(screen.getByTestId("api-key-details-revoke")).toHaveTextContent("Revoke");
    });
  });

  describe("when the reader chooses Rotate", () => {
    /** @scenario Rotate asks for confirmation before the old secret stops working */
    it("asks first, says the current secret stops at once, and rotates nothing yet", async () => {
      const user = userEvent.setup();
      renderWithApiKeyHost(<ApiKeysScreen />);

      await user.click(screen.getByRole("button", { name: "Actions for API key CI Pipeline" }));
      await user.click(await screen.findByRole("menuitem", { name: "Rotate" }));

      const dialog = await screen.findByRole("alertdialog", { name: "Rotate API key" });
      expect(dialog).toHaveTextContent("The current secret stops working immediately");
      expect(mutations.rotate).not.toHaveBeenCalled();

      await user.click(within(dialog).getByRole("button", { name: /cancel/i }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(mutations.rotate).not.toHaveBeenCalled();
    });

    /** @scenario The new secret is shown once with a copy button */
    it("shows the new secret once with a copy button, then leaves the key listed", async () => {
      const user = userEvent.setup();
      renderWithApiKeyHost(<ApiKeysScreen />);

      await user.click(screen.getByRole("button", { name: "Open API key CI Pipeline" }));
      await user.click(await screen.findByTestId("api-key-details-rotate"));
      await user.click(await screen.findByTestId("api-key-rotate-confirm"));

      expect(mutations.rotate).toHaveBeenCalledWith({ organizationId: "org-1", apiKeyId: "key-1" });
      expect(await screen.findByText("Key rotated")).toBeInTheDocument();
      expect(
        within(screen.getByTestId("token-created-key")).getByText("CI Pipeline"),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Copy API key" })).toBeInTheDocument();

      await user.click(screen.getByTestId("token-created-done"));
      await waitFor(() => expect(screen.queryByText("Key rotated")).toBeNull());
      expect(screen.getByRole("button", { name: "Open API key CI Pipeline" })).toBeInTheDocument();
    });
  });
});

describe("given keys bound at different scopes", () => {
  beforeEach(() => {
    state.keys = [
      keyRow(),
      keyRow({
        id: "key-other",
        name: "Growth key",
        grants: [
          {
            id: "rb-2",
            role: "ADMIN",
            customRoleId: null,
            customRoleName: null,
            customRolePermissions: null,
            scopeType: "TEAM",
            scopeId: "team-2",
            scopeName: "Growth",
          },
        ],
      }),
    ];
  });

  describe("when the filter's options are offered", () => {
    /** @scenario The available-scopes derivation is shared between api-keys and model-providers */
    it("offers exactly what the host answered, never a list the screen derived", () => {
      // The platform page derived these from the organization graph with
      // `useAvailableScopes`, which the model-providers page also called. That
      // hook did not travel: BOTH families now read the same three-field shape
      // off their host, which is the same graph read on the same cache entry.
      const host = new FakeApiKeyHost({
        availableScopes: {
          organization: { id: "org-1", name: "ACME" },
          teams: [{ id: "team-1", name: "Platform" }],
          projects: [{ id: "proj-1", name: "Web App", teamId: "team-1" }],
        },
      });
      renderWithApiKeyHost(<ApiKeysScreen />, host);
      // Resolving `TEAM:team-1` to a filter at all is what proves the screen
      // read the host's list: a name it does not know falls back to "all".
      expect(host.availableScopes().teams).toEqual([{ id: "team-1", name: "Platform" }]);
    });
  });

  describe("when the address already carries a scope", () => {
    /** @scenario Filter selection survives reload via the URL, not localStorage */
    it("narrows the table from the address alone, with no click", () => {
      renderWithApiKeyHost(
        <ApiKeysScreen />,
        new FakeApiKeyHost({ query: { [API_KEY_SCOPE_QUERY_KEY]: "TEAM:team-1" } }),
      );
      expect(screen.getByText("CI Pipeline")).toBeInTheDocument();
      expect(screen.queryByText("Growth key")).toBeNull();
    });
  });

  describe("when the address names a scope the reader can no longer see", () => {
    /** @scenario A stale URL pointing to a deleted scope falls back to "All you can see" */
    it("falls back to everything rather than rendering an empty table", () => {
      renderWithApiKeyHost(
        <ApiKeysScreen />,
        new FakeApiKeyHost({ query: { [API_KEY_SCOPE_QUERY_KEY]: "TEAM:deleted-team" } }),
      );
      expect(screen.getByText("CI Pipeline")).toBeInTheDocument();
      expect(screen.getByText("Growth key")).toBeInTheDocument();
    });
  });

  describe("when a scope is picked", () => {
    /** @scenario Filter selection survives reload via the URL, not localStorage */
    it("writes the whole next query rather than keeping a mirror in state", async () => {
      const user = userEvent.setup();
      const { host } = renderWithApiKeyHost(
        <ApiKeysScreen />,
        new FakeApiKeyHost({ query: { keep: "me" } }),
      );
      await user.click(screen.getByTestId("filter-team-1"));
      expect(host.queryWrites).toEqual([{ keep: "me", [API_KEY_SCOPE_QUERY_KEY]: "TEAM:team-1" }]);
    });

    /** @scenario Filter selection survives reload via the URL, not localStorage */
    it("clears the parameter when the filter goes back to all", async () => {
      const user = userEvent.setup();
      const { host } = renderWithApiKeyHost(
        <ApiKeysScreen />,
        new FakeApiKeyHost({ query: { [API_KEY_SCOPE_QUERY_KEY]: "TEAM:team-1" } }),
      );
      await user.click(screen.getByTestId("filter-all"));
      expect(host.queryWrites).toEqual([{ [API_KEY_SCOPE_QUERY_KEY]: void 0 }]);
    });
  });

  describe("when the filter narrows everything away", () => {
    /** @scenario Filter with zero matches shows a plain empty state */
    it("says so, and says something different when there are simply no keys", () => {
      // A reader who cannot manage the project sees no Project API Key row to fill the table.
      const grants = new Set(["organization:view"]);
      state.keys = [];
      const { unmount } = renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost({ grants }));
      expect(screen.getByText("No API keys")).toBeInTheDocument();
      expect(screen.getByText("Create one to get started.")).toBeInTheDocument();
      unmount();

      state.keys = [keyRow({ grants: [] })];
      renderWithApiKeyHost(
        <ApiKeysScreen />,
        new FakeApiKeyHost({ grants, query: { [API_KEY_SCOPE_QUERY_KEY]: "TEAM:team-1" } }),
      );
      expect(screen.getByText(/No keys match the current scope/)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /How API keys are scoped/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Clear filters" })).toBeInTheDocument();
    });
  });
});

const LIVE_LEGACY_KEY = {
  projectId: "proj-1",
  projectName: "Web App",
  projectSlug: "web-app",
  isPersonal: false,
  lastUsedAt: "2026-10-25T12:00:00.000Z",
};
const OTHER_LIVE_LEGACY_KEY = {
  projectId: "proj-2",
  projectName: "Checkout",
  projectSlug: "checkout",
  isPersonal: false,
  lastUsedAt: null,
};
const ADMIN = [{ id: "user-1", name: "Dev", email: "dev@example.com" }];

const confirmLegacyRevoke = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(
    screen.getByRole("button", { name: "Actions for the legacy project key of Web App (web-app)" }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Revoke" }));
  await user.click(await screen.findByTestId("legacy-key-revoke-confirm"));
};

const createReplacementKey = async (user: ReturnType<typeof userEvent.setup>) => {
  await confirmLegacyRevoke(user);
  await user.click(await screen.findByRole("button", { name: "Create secret key" }));
};

describe("given an admin sees the old keys of many shared projects and one personal project", () => {
  /** @scenario "The API keys page asks the notice only for personal projects whose old key it lists" */
  it("asks the refusal notice for the personal project alone", () => {
    state.members = ADMIN;
    state.legacyKeys = [
      ...Array.from({ length: 200 }, (_, index) => ({
        ...LIVE_LEGACY_KEY,
        projectId: `shared-${index}`,
        projectSlug: `shared-${index}`,
      })),
      { ...OTHER_LIVE_LEGACY_KEY, isPersonal: true },
    ];
    renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

    const asked = screen
      .getAllByTestId("legacy-key-refusal-notice-asked")
      .map((notice) => notice.getAttribute("data-project-id"));
    expect(asked).toEqual(["proj-2"]);
  });
});

describe("given the notice of a personal project that is not the one in view", () => {
  /** @scenario "The notice's button opens a personal key for its own project" */
  it("writes that project into the address that opens its personal key", async () => {
    const user = userEvent.setup();
    state.legacyKeys = [{ ...OTHER_LIVE_LEGACY_KEY, isPersonal: true }];
    const host = new FakeApiKeyHost({ query: { keep: "me" } });
    renderWithApiKeyHost(<ApiKeysScreen />, host);

    await user.click(screen.getByRole("button", { name: "Notice: create a personal key" }));

    expect(host.queryWrites).toEqual([{ keep: "me", [PERSONAL_KEY_FOR_QUERY_KEY]: "proj-2" }]);
  });
});

describe("given the address names a personal project to make a key for", () => {
  /** @scenario "The notice's button opens a personal key for its own project" */
  /** @scenario "The home's button opens a personal key for its own project" */
  it("opens the create drawer with that project and a personal key", async () => {
    const user = userEvent.setup();
    state.orgProjects.push({ id: "proj-2", name: "Checkout", teamId: "team-2" });
    state.myBindings = [{ scopeType: "TEAM", scopeId: "team-2", role: "ADMIN" }];
    renderWithApiKeyHost(
      <ApiKeysScreen />,
      new FakeApiKeyHost({ query: { [PERSONAL_KEY_FOR_QUERY_KEY]: "proj-2" } }),
    );

    await user.click(await screen.findByRole("button", { name: "Create secret key" }));

    expect(mutations.create).toHaveBeenCalledWith(
      expect.objectContaining({
        keyType: "personal",
        bindings: [{ role: "ADMIN", scopeType: "PROJECT", scopeId: "proj-2" }],
      }),
    );
  });
});

describe("given the project still has a legacy key", () => {
  describe("when an organization admin opens the keys page", () => {
    /** @scenario The legacy key is listed as a row an admin can revoke */
    /** @scenario The legacy project key can only be revoked from the keys page */
    it("lists it with a Legacy badge, its project and last use, and offers only Revoke", async () => {
      const user = userEvent.setup();
      state.members = ADMIN;
      state.legacyKeys = [LIVE_LEGACY_KEY];
      renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

      const row = screen.getByTestId("legacy-key-row");
      expect(within(row).getByText("Legacy")).toBeInTheDocument();
      expect(within(row).getByText("Web App")).toBeInTheDocument();
      expect(within(row).queryByText("Never used")).toBeNull();
      expect(screen.queryByRole("button", { name: "Copy secret key" })).toBeNull();

      await user.click(
        screen.getByRole("button", {
          name: "Actions for the legacy project key of Web App (web-app)",
        }),
      );
      const actions = await screen.findAllByRole("menuitem");
      expect(actions.map((action) => action.textContent)).toEqual(["Revoke"]);
    });

    /** @scenario A banner tells an admin that legacy project keys are going away */
    it("shows the banner until the legacy key is revoked", () => {
      state.members = ADMIN;
      state.legacyKeys = [LIVE_LEGACY_KEY];
      renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

      const banner = screen.getByTestId("legacy-project-key-banner");
      expect(banner).toHaveTextContent("Legacy project keys are going away");
      expect(
        within(banner).getByRole("button", { name: "Revoke and replace" }),
      ).toBeInTheDocument();
    });

    /** @scenario The banner's button revokes and replaces the legacy key */
    it("opens the revoke dialog from the banner", async () => {
      const user = userEvent.setup();
      state.members = ADMIN;
      state.legacyKeys = [LIVE_LEGACY_KEY];
      renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

      await user.click(
        within(screen.getByTestId("legacy-project-key-banner")).getByRole("button", {
          name: "Revoke and replace",
        }),
      );

      expect(await screen.findByTestId("legacy-key-revoke-confirm")).toBeInTheDocument();
    });

    it("lists it even when the organization has no other key", () => {
      state.members = ADMIN;
      state.legacyKeys = [{ ...LIVE_LEGACY_KEY, lastUsedAt: null }];
      renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

      expect(screen.queryByTestId("api-keys-empty")).toBeNull();
      expect(
        within(screen.getByTestId("legacy-key-row")).getByText("Never used"),
      ).toBeInTheDocument();
    });
  });

  describe("when the admin revokes it", () => {
    beforeEach(() => {
      state.members = ADMIN;
      state.legacyKeys = [LIVE_LEGACY_KEY];
    });

    /** @scenario Revoking the legacy key says an API key takes its place */
    it("says the key stops working and a new API key is shown once", async () => {
      const user = userEvent.setup();
      renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

      await user.click(
        screen.getByRole("button", {
          name: "Actions for the legacy project key of Web App (web-app)",
        }),
      );
      await user.click(await screen.findByRole("menuitem", { name: "Revoke" }));

      expect(await screen.findByText("Revoke the legacy project key?")).toBeInTheDocument();
      expect(screen.getByText(/stops working within seconds/)).toHaveTextContent(
        /create a new API key for Web App\s*\(web-app\), which we show to you once/,
      );
      expect(mutations.revokeLegacy).not.toHaveBeenCalled();
    });

    /** @scenario Confirming the legacy key revoke revokes it and opens the create drawer filled in */
    it("revokes the legacy key, then opens the create drawer with its replacement", async () => {
      const user = userEvent.setup();
      const host = new FakeApiKeyHost();
      renderWithApiKeyHost(<ApiKeysScreen />, host);

      await confirmLegacyRevoke(user);

      expect(mutations.revokeLegacy).toHaveBeenCalledWith({ projectId: "proj-1" });
      expect(mutations.invalidateLegacy).toHaveBeenCalled();
      expect(host.successes).toContainEqual({ title: "Legacy project key revoked" });
      expect(
        await screen.findByRole("heading", { name: "Create new secret key" }),
      ).toBeInTheDocument();
      expect(screen.queryByTestId("legacy-key-row")).toBeNull();
      expect(screen.queryByTestId("legacy-project-key-banner")).toBeNull();
      expect(screen.getByTestId("api-key-name")).toHaveValue("Project API Key");
      const notice = screen.getByTestId("legacy-key-revoked-notice");
      expect(notice).toHaveTextContent("The legacy project key no longer works");
      expect(notice).toHaveTextContent("this project may have no working key until you create one");
      // An expiry is already chosen (none), so the drawer asks for no other.
      expect(screen.queryByTestId("api-key-expiration-hint")).toBeNull();
      expect(mutations.create).not.toHaveBeenCalled();
    });

    /** @scenario Revoking the legacy key swaps it for an API key */
    it("creates a full-access service key on this project and shows the token", async () => {
      const user = userEvent.setup();
      renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

      await createReplacementKey(user);

      expect(mutations.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Project API Key",
          description: "Project API Key",
          expiresAt: undefined,
          permissionMode: "all",
          keyType: "service",
          bindings: [{ role: "ADMIN", scopeType: "PROJECT", scopeId: "proj-1" }],
        }),
      );
      expect(mutations.revokeLegacy).toHaveBeenCalledTimes(1);
      expect(
        within(await screen.findByTestId("token-created-key")).getByText("Project API Key"),
      ).toBeInTheDocument();
    });

    /** @scenario A failed revoke keeps the legacy key and opens no drawer */
    it("keeps the legacy key and opens no drawer when the revoke fails", async () => {
      const user = userEvent.setup();
      state.legacyRevokeFails = true;
      const host = new FakeApiKeyHost();
      renderWithApiKeyHost(<ApiKeysScreen />, host);

      await confirmLegacyRevoke(user);

      expect(host.failures.map((failure) => failure.fallbackTitle)).toContain(
        "Couldn't revoke the legacy project key",
      );
      expect(screen.queryByRole("heading", { name: "Create new secret key" })).toBeNull();
      expect(screen.getByTestId("legacy-key-row")).toBeInTheDocument();
      // The confirm stays open and usable, so the reader can retry.
      expect(screen.getByTestId("legacy-key-revoke-confirm")).toBeEnabled();
      expect(mutations.create).not.toHaveBeenCalled();
    });

    /** @scenario A failed create after the revoke keeps the drawer open */
    it("keeps the drawer open with the error when the new key cannot be created", async () => {
      const user = userEvent.setup();
      state.createFails = true;
      const host = new FakeApiKeyHost();
      renderWithApiKeyHost(<ApiKeysScreen />, host);

      await createReplacementKey(user);

      await waitFor(() => expect(mutations.create).toHaveBeenCalled());
      expect(host.failures.map((failure) => failure.fallbackTitle)).toContain(
        "Couldn't create API key",
      );
      expect(screen.getByRole("heading", { name: "Create new secret key" })).toBeInTheDocument();
    });
  });

  describe("when a reader who cannot manage the project opens the keys page", () => {
    it("shows no legacy row and no error, since the read answered none", () => {
      state.members = [];
      // The read is organisation-wide, and answers only the projects the reader may manage.
      state.legacyKeys = [];
      renderWithApiKeyHost(
        <ApiKeysScreen />,
        new FakeApiKeyHost({ grants: new Set(["organization:view"]) }),
      );

      expect(screen.queryByTestId("legacy-key-row")).toBeNull();
      expect(screen.queryByTestId("legacy-project-key-banner")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  describe("when a project admin who is not an organization admin opens the keys page", () => {
    it("lists the row, since the read answered their project", () => {
      state.members = [];
      state.legacyKeys = [LIVE_LEGACY_KEY];
      renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

      expect(screen.getByTestId("legacy-key-row")).toBeInTheDocument();
      expect(screen.getByTestId("legacy-project-key-banner")).toBeInTheDocument();
    });

    /** @scenario A project admin's swap gets a personal key with their role */
    it("swaps it for a personal key with the admin role they hold on the project's team", async () => {
      const user = userEvent.setup();
      state.legacyKeys = [LIVE_LEGACY_KEY];
      state.myBindings = [{ scopeType: "TEAM", scopeId: "team-1", role: "ADMIN" }];
      renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

      await createReplacementKey(user);

      expect(mutations.create).toHaveBeenCalledWith(
        expect.objectContaining({
          keyType: "personal",
          bindings: [{ role: "ADMIN", scopeType: "PROJECT", scopeId: "proj-1" }],
        }),
      );
      expect(mutations.revokeLegacy).toHaveBeenCalledWith({ projectId: "proj-1" });
    });

    /** @scenario Revoke waits until the reader's roles are known */
    it("keeps Revoke unavailable while their roles are still loading", async () => {
      const user = userEvent.setup();
      state.legacyKeys = [LIVE_LEGACY_KEY];
      state.myBindings = undefined;
      renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

      await user.click(
        screen.getByRole("button", {
          name: "Actions for the legacy project key of Web App (web-app)",
        }),
      );
      await user.click(await screen.findByRole("menuitem", { name: "Revoke" }));

      expect(await screen.findByTestId("legacy-key-revoke-confirm")).toBeDisabled();
    });

    /** @scenario Revoke says so when the reader's roles could not be read */
    it("keeps Revoke unavailable and says why when their roles could not be read", async () => {
      const user = userEvent.setup();
      state.legacyKeys = [LIVE_LEGACY_KEY];
      state.myBindingsFail = true;
      renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

      await user.click(
        screen.getByRole("button", {
          name: "Actions for the legacy project key of Web App (web-app)",
        }),
      );
      await user.click(await screen.findByRole("menuitem", { name: "Revoke" }));

      expect(await screen.findByTestId("legacy-key-revoke-confirm")).toBeDisabled();
      expect(mutations.revokeLegacy).not.toHaveBeenCalled();
      expect(mutations.create).not.toHaveBeenCalled();
    });

    /** @scenario A swap whose new key could not send traces keeps the legacy key */
    it("keeps the legacy key and creates nothing when their role could not send traces", async () => {
      const user = userEvent.setup();
      state.legacyKeys = [LIVE_LEGACY_KEY];
      const host = new FakeApiKeyHost();
      renderWithApiKeyHost(<ApiKeysScreen />, host);

      await confirmLegacyRevoke(user);

      expect(mutations.create).not.toHaveBeenCalled();
      expect(mutations.revokeLegacy).not.toHaveBeenCalled();
      expect(host.failures.map((failure) => failure.fallbackTitle)).toContain(
        "Couldn't revoke the legacy project key",
      );
    });
  });
});

describe("given two projects in the organisation still have a legacy key", () => {
  beforeEach(() => {
    state.members = ADMIN;
    state.legacyKeys = [LIVE_LEGACY_KEY, OTHER_LIVE_LEGACY_KEY];
  });

  /** @scenario The banner names every live project without a bulk revoke action */
  /** @scenario Every project in the organisation with a live legacy key gets its own row */
  it("lists a row per project, each scoped to its own project and with its own Revoke", async () => {
    const user = userEvent.setup();
    renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

    const rows = screen.getAllByTestId("legacy-key-row");
    expect(rows.map((row) => row.dataset.projectId)).toEqual(["proj-1", "proj-2"]);
    expect(within(rows[0]!).getByText("Web App")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("Checkout")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("Never used")).toBeInTheDocument();
    const banner = screen.getByTestId("legacy-project-key-banner");
    expect(banner).toHaveTextContent("Web App, Checkout");
    expect(within(banner).queryByRole("button", { name: "Revoke and replace" })).toBeNull();

    await user.click(
      within(rows[1]!).getByRole("button", {
        name: "Actions for the legacy project key of Checkout (checkout)",
      }),
    );
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual([
      "Revoke",
    ]);
  });

  /** @scenario Same-named projects remain distinguishable before revoking a legacy key */
  it("identifies same-named projects by slug in rows, actions and confirmation", async () => {
    const user = userEvent.setup();
    state.legacyKeys = [LIVE_LEGACY_KEY, { ...OTHER_LIVE_LEGACY_KEY, projectName: "Web App" }];
    renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

    const rows = screen.getAllByTestId("legacy-key-row");
    expect(within(rows[0]!).getByText("web-app")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("checkout")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", {
        name: "Actions for the legacy project key of Web App (checkout)",
      }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Revoke" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("Web App (checkout)");
    await user.click(screen.getByTestId("legacy-key-revoke-confirm"));

    expect(mutations.revokeLegacy).toHaveBeenCalledWith({ projectId: "proj-2" });
    expect(screen.getByTestId("legacy-key-row")).toHaveAttribute("data-project-id", "proj-1");
  });

  /** @scenario A replacement key's snippets name the replaced project */
  it.each(["service", "personal"] as const)(
    "uses the replaced project in %s key snippets when another project is remembered",
    async (keyType) => {
      const user = userEvent.setup();
      state.members = keyType === "service" ? ADMIN : [];
      state.myBindings = [{ scopeType: "PROJECT", scopeId: "proj-2", role: "ADMIN" }];
      state.orgProjects.push({ id: "proj-2", name: "Checkout", teamId: "team-1" });
      const host = new FakeApiKeyHost();
      renderWithApiKeyHost(<ApiKeysScreen />, host);

      await user.click(
        screen.getByRole("button", {
          name: "Actions for the legacy project key of Checkout (checkout)",
        }),
      );
      await user.click(await screen.findByRole("menuitem", { name: "Revoke" }));
      await user.click(await screen.findByTestId("legacy-key-revoke-confirm"));
      await user.click(await screen.findByRole("button", { name: "Create secret key" }));

      expect(mutations.create).toHaveBeenCalledWith(
        expect.objectContaining({
          keyType,
          bindings: [{ role: "ADMIN", scopeType: "PROJECT", scopeId: "proj-2" }],
        }),
      );
      expect(await screen.findByTestId("token-created-project")).toHaveTextContent("Checkout");
      await user.click(screen.getByRole("button", { name: "Copy config" }));
      expect(host.copies.at(-1)?.text).toContain('"LANGWATCH_PROJECT_ID": "proj-2"');
      expect(host.copies.at(-1)?.text).not.toContain("proj-1");
    },
  );

  /** @scenario Legacy key loading does not show an empty key list */
  it("keeps the list loading until the legacy key read answers", () => {
    state.legacyKeys = [];
    state.legacyKeysLoading = true;
    const { container } = renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

    expect(container.querySelector("[data-loading-row]")).toBeInTheDocument();
    expect(screen.queryByTestId("api-keys-empty")).toBeNull();
    expect(screen.queryByText("No keys match the current scope")).toBeNull();
  });

  /** @scenario Revoking one project's legacy key leaves the other project's row and the banner */
  it("drops only the revoked project's row and keeps the banner for the other", async () => {
    const user = userEvent.setup();
    renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

    await confirmLegacyRevoke(user);

    expect(mutations.revokeLegacy).toHaveBeenCalledWith({ projectId: "proj-1" });
    const rows = await screen.findAllByTestId("legacy-key-row");
    expect(rows.map((row) => row.dataset.projectId)).toEqual(["proj-2"]);
    expect(screen.getByTestId("legacy-project-key-banner")).toBeInTheDocument();
  });

  /** @scenario The banner goes once no project in the organisation holds a live legacy key */
  it("shows no row and no banner once both were revoked", () => {
    state.legacyKeys = [];
    renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

    expect(screen.queryByTestId("legacy-key-row")).toBeNull();
    expect(screen.queryByTestId("legacy-project-key-banner")).toBeNull();
  });

  it("lists only the project the reader may manage, as the read answered it", () => {
    state.members = [];
    state.legacyKeys = [OTHER_LIVE_LEGACY_KEY];
    renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

    const rows = screen.getAllByTestId("legacy-key-row");
    expect(rows.map((row) => row.dataset.projectId)).toEqual(["proj-2"]);
  });
});

describe("given the project never had a legacy key", () => {
  describe("when an organization admin opens the keys page", () => {
    /** @scenario A project that never had a legacy key shows no legacy row */
    it("reads the status as absent and shows no legacy row", () => {
      state.members = ADMIN;
      state.legacyKeys = [];
      renderWithApiKeyHost(<ApiKeysScreen />, new FakeApiKeyHost());

      expect(screen.queryByTestId("legacy-key-row")).toBeNull();
      expect(screen.queryByTestId("legacy-project-key-banner")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });
});

describe("given a reader who is not an organization admin", () => {
  /** @scenario A member manages only their own keys */
  /** @scenario A member sees the page and not the write controls */
  it("offers the actions menu on their own key and on nobody else's", () => {
    state.members = [];
    state.keys = [keyRow(), keyRow({ id: "key-3", name: "Someone else's", userId: "user-9" })];
    renderWithApiKeyHost(<ApiKeysScreen />);
    expect(
      screen.getByRole("button", { name: "Actions for API key CI Pipeline" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Actions for API key Someone else's" })).toBeNull();
  });
});

describe("given a key is being created", () => {
  describe("when the form would send a key bound to nothing", () => {
    // A reader who empties the scope picker and submits gets a sentence naming
    // what to do, and the key is never minted.
    /** @scenario A key needs at least one scope */
    it("refuses with a sentence the reader can act on and never mints the key", async () => {
      const user = userEvent.setup();
      const host = new FakeApiKeyHost();
      renderWithApiKeyHost(<ApiKeysScreen />, host);

      await user.click(screen.getByRole("button", { name: /Create new secret key/ }));
      expect(
        await screen.findByRole("heading", { name: "Create new secret key" }),
      ).toBeInTheDocument();

      await user.type(screen.getByPlaceholderText("e.g., CI Pipeline, Local Dev"), "CI");
      await user.click(screen.getByTestId("clear-scopes"));
      await user.click(screen.getByRole("button", { name: "Create secret key" }));

      // The form now names the missing scope itself, so the screen's own guard
      // is behind it and no failure toast is raised.
      expect(await screen.findByText("Choose where this key can be used.")).toBeInTheDocument();
      expect(host.failures).toHaveLength(0);
      // Nothing went out: a form that refuses never reaches the mint.
      expect(mutations.create).not.toHaveBeenCalled();
    });
  });

  describe("when the mint answers", () => {
    /** @scenario "Copy this token now — the reveal is one-time" */
    it("reveals the token once and cannot show it again after the dialog closes", async () => {
      const user = userEvent.setup();
      renderWithApiKeyHost(<ApiKeysScreen />);

      await user.click(screen.getByRole("button", { name: /Create new secret key/ }));
      await user.type(screen.getByPlaceholderText("e.g., CI Pipeline, Local Dev"), "CI");
      await user.click(screen.getByRole("button", { name: "Create secret key" }));

      expect(await screen.findByText("Token created")).toBeInTheDocument();
      // The dialog names the key just created, from the form the screen kept.
      expect(within(screen.getByTestId("token-created-key")).getByText("CI")).toBeInTheDocument();
      expect(
        screen.getByText("Copy this token now. You won't be able to see it again."),
      ).toBeInTheDocument();

      await user.click(screen.getAllByRole("button", { name: /close/i })[0]!);
      await waitFor(() => expect(screen.queryByText("Token created")).toBeNull());
      // Reopening the create flow shows a blank form, never the token that was
      // just minted: the value lives in state the close cleared.
      await user.click(screen.getByRole("button", { name: /Create new secret key/ }));
      expect(
        await screen.findByRole("heading", { name: "Create new secret key" }),
      ).toBeInTheDocument();
      expect(screen.queryByText("Token created")).toBeNull();
    });
  });
});

describe("given legacy keys on projects under different teams", () => {
  const scopes = {
    organization: { id: "org-1", name: "ACME" },
    teams: [
      { id: "team-1", name: "Platform" },
      { id: "team-2", name: "Growth" },
    ],
    projects: [
      { id: "proj-1", name: "Web App", teamId: "team-1" },
      { id: "proj-2", name: "Checkout", teamId: "team-2" },
    ],
  };
  const openFiltered = (scope: string) =>
    renderWithApiKeyHost(
      <ApiKeysScreen />,
      new FakeApiKeyHost({ availableScopes: scopes, query: { [API_KEY_SCOPE_QUERY_KEY]: scope } }),
    );
  const legacyRowProjects = () =>
    screen.queryAllByTestId("legacy-key-row").map((row) => {
      const label = within(row)
        .getByRole("button", { name: /^Actions for the legacy project key of / })
        .getAttribute("aria-label");
      return /of (.+) \(/.exec(label ?? "")?.[1] ?? "";
    });

  beforeEach(() => {
    state.members = ADMIN;
    state.legacyKeys = [LIVE_LEGACY_KEY, OTHER_LIVE_LEGACY_KEY];
  });

  describe("when the filter names one project or one team", () => {
    /** @scenario A legacy project key follows the scope filter like a key bound to its project */
    it("lists only the legacy keys on that branch, and the banner still names both", () => {
      const { unmount } = openFiltered("PROJECT:proj-1");
      expect(legacyRowProjects()).toEqual(["Web App"]);
      unmount();

      openFiltered("TEAM:team-2");
      expect(legacyRowProjects()).toEqual(["Checkout"]);
      const banner = screen.getByTestId("legacy-project-key-banner");
      expect(banner).toHaveTextContent("Web App");
      expect(banner).toHaveTextContent("Checkout");
    });
  });

  describe("when the filter leaves only another project's legacy key", () => {
    /** @scenario A filter that leaves only other projects' legacy keys shows the empty state */
    it("shows the no-match row", () => {
      state.legacyKeys = [OTHER_LIVE_LEGACY_KEY];
      openFiltered("PROJECT:proj-1");
      expect(legacyRowProjects()).toEqual([]);
      expect(screen.getByText(/No keys match the current scope/)).toBeInTheDocument();
    });
  });
});
