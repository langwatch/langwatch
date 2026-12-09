/**
 * @vitest-environment jsdom
 * Pins what the edit drawer sends: only changed text, the permission mode, and the bindings.
 */

import { computePermissionsFromSelections } from "@langwatch/api-key-contract";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithApiKeyHost } from "../../../testing.tsx";
import { EditApiKeyDrawer } from "../edit-api-key-drawer.tsx";

const { state } = vi.hoisted(() => ({ state: { ceilingLoading: false } }));

// The picker has its own suite in authz; this file pins what the drawer sends.
// The ceiling is the server's answer; faked here over the seeded bindings.
vi.mock("../../../behavior/use-grantable-permissions.ts", async () => {
  const { fakeGrantableHook } = await import("./support/fake-grantable.ts");
  const answer = fakeGrantableHook({
    bindings: () => [{ scopeType: "ORGANIZATION", scopeId: "org-1", role: "ADMIN" }],
  });
  return {
    useGrantablePermissions: (input: Parameters<typeof answer>[0]) =>
      state.ceilingLoading && !input.isServiceKey
        ? { permissions: [], isLoading: true, isError: false, refetch: () => undefined }
        : answer(input),
  };
});

vi.mock("@langwatch/design-system/scope-chip-picker", () => ({ ScopeChipPicker: () => null }));

vi.mock("@langwatch/design-system/provider-scope-chips", () => ({
  ProviderScopeChips: () => null,
}));

vi.mock("@langwatch/design-system/scope-filter", () => ({ ScopeFilter: () => null }));

vi.mock("../../blocks/permission-category-list.tsx", () => ({
  PermissionCounter: ({ count }: { count: number }) => <span data-testid="counter">{count}</span>,
  PermissionCategoryList: ({ selections }: { selections: Record<string, string> }) => (
    <pre data-testid="selections">{JSON.stringify(selections)}</pre>
  ),
}));

type Props = ComponentProps<typeof EditApiKeyDrawer>;

function keyRow(
  overrides: Partial<NonNullable<Props["apiKey"]>> = {},
): NonNullable<Props["apiKey"]> {
  return {
    id: "key-1",
    lookupIdPrefix: "ab12c",
    name: "CI Pipeline",
    description: "old words",
    permissionMode: "all",
    userId: null,
    userName: null,
    userEmail: null,
    createdByUserId: "user-1",
    createdByUserName: "Dev",
    createdAt: "2026-01-01T00:00:00.000Z",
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
        scopeType: "PROJECT",
        scopeId: "proj-1",
        scopeName: "Web App",
      },
    ],
    ...overrides,
  };
}

function renderDrawer(apiKey: Props["apiKey"]) {
  const onSave = vi.fn<Props["onSave"]>();
  renderWithApiKeyHost(
    <EditApiKeyDrawer
      apiKey={apiKey}
      isUpdating={false}
      myBindings={{
        data: [
          {
            id: "rb-mine",
            scopeType: "ORGANIZATION",
            scopeId: "org-1",
            role: "ADMIN",
            customRoleId: null,
            scopeName: "ACME",
            customRoleName: null,
          },
        ],
        isLoading: false,
        isError: false,
      }}
      orgProjects={[{ id: "proj-1", name: "Web App", teamId: "team-1" }]}
      orgTeams={[{ id: "team-1", name: "Platform" }]}
      organizationId="org-1"
      organizationName="ACME"
      currentTeamId="team-1"
      currentProjectId="proj-1"
      onClose={() => void 0}
      onSave={onSave}
    />,
  );
  return onSave;
}

const save = () => screen.getByRole("button", { name: "Save" });

afterEach(() => {
  cleanup();
  state.ceilingLoading = false;
});

describe("given a personal restricted key whose access is still loading", () => {
  describe("when Save is pressed", () => {
    it("keeps Save disabled and sends nothing, rather than a key with no permissions", async () => {
      state.ceilingLoading = true;
      const onSave = renderDrawer(
        keyRow({
          userId: "user-1",
          userName: "Dev",
          permissionMode: "restricted",
          grants: [
            {
              id: "rb-1",
              role: "CUSTOM",
              customRoleId: null,
              customRoleName: null,
              customRolePermissions: ["traces:view"],
              scopeType: "PROJECT",
              scopeId: "proj-1",
              scopeName: "Web App",
            },
          ],
        }),
      );
      expect(save()).toBeDisabled();
      await userEvent.setup().click(save());
      expect(onSave).not.toHaveBeenCalled();
    });
  });
});

describe("given a service key with all permissions", () => {
  describe("when it is saved unchanged", () => {
    it("sends no name or description and re-derives the bindings", async () => {
      const onSave = renderDrawer(keyRow());
      await userEvent.setup().click(save());
      expect(onSave.mock.calls).toEqual([
        [
          {
            apiKeyId: "key-1",
            name: undefined,
            description: undefined,
            permissionMode: "all",
            scopeType: "PROJECT",
            scopeId: "proj-1",
            permissions: undefined,
            bindings: [{ role: "ADMIN", scopeType: "PROJECT", scopeId: "proj-1" }],
          },
        ],
      ]);
    });
  });

  describe("when the name is cleared and Save is pressed", () => {
    it("keeps Save clickable, names the missing field, focuses it and sends nothing", async () => {
      const user = userEvent.setup();
      const onSave = renderDrawer(keyRow());
      const [nameInput] = screen.getAllByRole("textbox");
      await user.clear(nameInput!);
      expect(save()).toBeEnabled();
      await user.click(save());
      expect(screen.getByText("Enter a name for this key.")).toBeInTheDocument();
      expect(nameInput).toHaveFocus();
      expect(onSave).not.toHaveBeenCalled();
      await user.type(nameInput!, "Renamed");
      await user.click(save());
      expect(onSave.mock.calls[0]?.[0]).toMatchObject({ name: "Renamed" });
    });
  });

  describe("when the name changes and the description is emptied", () => {
    it("sends the new name and a null description", async () => {
      const user = userEvent.setup();
      const onSave = renderDrawer(keyRow());
      const [nameInput] = screen.getAllByRole("textbox");
      await user.clear(nameInput!);
      await user.type(nameInput!, "Renamed");
      await user.clear(screen.getByDisplayValue("old words"));
      await user.click(save());
      expect(onSave.mock.calls[0]?.[0]).toMatchObject({ name: "Renamed", description: null });
    });
  });

  describe("when restricted is chosen with nothing selected", () => {
    it("preselects every category at its highest level and sends those permissions", async () => {
      const onSave = renderDrawer(keyRow());
      fireEvent.click(screen.getByText("Restricted"));
      const selections = JSON.parse((await screen.findByTestId("selections")).textContent ?? "{}");
      expect(Object.keys(selections).length).toBeGreaterThan(0);
      expect(Object.values(selections)).not.toContain("none");
      await userEvent.setup().click(save());
      const sent = onSave.mock.calls[0]?.[0];
      expect(sent?.permissionMode).toBe("restricted");
      expect(sent?.permissions).toEqual(computePermissionsFromSelections(selections));
      expect(sent?.permissions).toEqual(expect.arrayContaining(["sso:view", "sso:manage"]));
      expect(sent?.bindings).toEqual([{ role: "CUSTOM", scopeType: "PROJECT", scopeId: "proj-1" }]);
      expect(selections).toMatchInlineSnapshot(`
        {
          "agentCache": "write",
          "analytics": "write",
          "annotations": "write",
          "auditLog": "read",
          "cost": "read",
          "datasets": "write",
          "evaluations": "write",
          "experiments": "write",
          "featureFlags": "write",
          "gateway": "write",
          "governance": "write",
          "langy": "write",
          "members": "read",
          "models": "write",
          "organization": "write",
          "playground": "write",
          "project": "write",
          "prompts": "write",
          "scenarios": "write",
          "seatRequests": "write",
          "secrets": "write",
          "sso": "write",
          "subscription": "write",
          "team": "write",
          "traces": "write",
          "triggers": "write",
          "workflows": "write",
        }
      `);
    });
  });
});
