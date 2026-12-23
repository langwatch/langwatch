/**
 * @vitest-environment jsdom
 * Making a key for a member says what it won't open while overseer access is off.
 * Spec: specs/ai-gateway/governance/personal-project-readers.feature
 */

import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithApiKeyHost } from "../../../testing.tsx";
import { CreateApiKeyDrawer } from "../create-api-key-drawer.tsx";

const server = vi.hoisted(() => ({ areAdminsClosedOut: false, asked: [] as unknown[] }));

vi.mock("../../../behavior/use-grantable-permissions.ts", async () => {
  const { fakeGrantableHook } = await import("./support/fake-grantable.ts");
  return {
    useGrantablePermissions: fakeGrantableHook({
      bindings: () => [{ scopeType: "ORGANIZATION", scopeId: "org-1", role: "ADMIN" }],
    }),
  };
});

vi.mock("../../../behavior/api-key-api.ts", () => ({
  apiKeyApi: {
    apiKey: {
      orgMembers: {
        useQuery: () => ({
          data: [
            { id: "user-1", name: "Adam", email: "adam@acme.test" },
            { id: "user-olive", name: "Olive", email: "olive@acme.test" },
          ],
          isLoading: false,
        }),
      },
    },
    project: {
      personalPrivacy: {
        useQuery: (input: unknown) => {
          server.asked.push(input);
          return {
            data: {
              areAdminsClosedOut: server.areAdminsClosedOut,
              isClosed: false,
            },
          };
        },
      },
    },
  },
}));

vi.mock("@langwatch/design-system/provider-scope-chips", () => ({
  ProviderScopeChips: () => null,
}));

vi.mock("../../blocks/permission-category-list.tsx", () => ({
  PermissionCounter: () => null,
  PermissionCategoryList: () => null,
}));

const NOTE = "This key won't open their personal project. They can create one themselves.";

function Page() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Create new secret key
      </button>
      <CreateApiKeyDrawer
        isOpen={open}
        isCreating={false}
        myBindings={{
          data: [{ scopeType: "ORGANIZATION", scopeId: "org-1", role: "ADMIN" }],
          isLoading: false,
          isError: false,
          refetch: () => Promise.resolve(),
        }}
        orgProjects={[{ id: "proj-1", name: "Web App", teamId: "team-1" }]}
        orgTeams={[{ id: "team-1", name: "Platform" }]}
        organizationId="org-1"
        organizationName="Acme"
        currentTeamId="team-1"
        currentProjectId="proj-1"
        onClose={() => void 0}
        onCreate={() => void 0}
      />
    </>
  );
}

/** The drawer open on a personal key, which starts out as the reader's own. */
async function openDrawer() {
  const user = userEvent.setup();
  renderWithApiKeyHost(<Page />);
  await user.click(screen.getByRole("button", { name: "Create new secret key" }));
  await screen.findByTestId("quick-scope-project");
  return user;
}

async function pickOlive(user: ReturnType<typeof userEvent.setup>) {
  const trigger = screen
    .getAllByRole("combobox")
    .find((candidate) => within(candidate).queryByText("Adam"));
  if (!trigger) throw new Error("the drawer draws no user picker holding Adam");
  await user.click(trigger);
  await user.click(await screen.findByRole("option", { name: "Olive" }));
}

beforeEach(() => {
  server.areAdminsClosedOut = false;
  server.asked = [];
});
afterEach(() => cleanup());

describe("given an admin making a personal key", () => {
  /** @scenario "PP51 Making a key for a member says what it won't open" */
  it("says what a member's key won't open while overseer access is off", async () => {
    server.areAdminsClosedOut = true;
    const user = await openDrawer();
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(server.asked).toEqual([]);

    await pickOlive(user);
    expect(await screen.findByText(NOTE)).toBeInTheDocument();

    await user.click(screen.getByText("Service"));
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  /** @scenario "PP51 Making a key for a member says what it won't open" */
  it("says nothing while overseer access is on", async () => {
    const user = await openDrawer();
    await pickOlive(user);

    expect(server.asked).toContainEqual({ organizationId: "org-1" });
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});
