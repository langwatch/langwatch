/**
 * @vitest-environment jsdom
 *
 * The Data Privacy page opened with no project in scope reads and writes the organization's
 * own settings. Spec: modules/data-privacy/specs/organization-restricted-default.feature
 */

import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DataPrivacyHostApi,
  DataPrivacyHostProvider,
  type PrivacyBillingCurrencyReading,
  type PrivacyHostScope,
  type PrivacyLicence,
  type PrivacyRouteReading,
} from "../../../model/data-privacy-host.ts";
import DataPrivacyScreen from "../data-privacy-screen.tsx";

const {
  snapshot,
  projectRead,
  organizationRead,
  setForOrganizationScope,
  invalidated,
  organizationReadState,
} = vi.hoisted(() => {
  const category = { disposition: "capture" as const, audience: {} };
  const baseline = {
    categories: { input: category, output: category, system: category, tools: category },
    pii: { level: "essential" as const, entities: [], exceptPatterns: [] },
    secrets: { enabled: true, customPatterns: [] },
    customAttributes: [],
  };
  return {
    setForOrganizationScope: vi.fn(async (_input: unknown) => undefined),
    invalidated: { project: [] as unknown[], organization: [] as unknown[] },
    organizationReadState: { error: null as Error | null, refetch: vi.fn(async () => undefined) },
    projectRead: [] as unknown[],
    organizationRead: [] as unknown[],
    snapshot: {
      projectId: null,
      available: {
        organization: { id: "org-1", name: "Acme" },
        departments: [],
        teams: [],
        projects: [],
      },
      audienceOptions: { groups: [], apiKeys: [], canAddApiKeys: true },
      effective: baseline,
      effectiveTeam: baseline,
      effectiveTeams: {},
      effectiveProjects: {},
      effectiveOrganization: baseline,
      piiRedactionModelAccepted: false,
      rules: [
        {
          scopeType: "ORGANIZATION" as const,
          scopeId: "org-1",
          name: "Acme",
          personalOnly: false,
          config: {
            categories: { input: { disposition: "restrict" as const, audience: { admins: true } } },
          },
        },
      ],
    },
  };
});

vi.mock("../../../behavior/data-privacy-api.ts", () => {
  const mutation = () => ({ mutateAsync: async () => undefined, isPending: false });
  return {
    dataPrivacyApi: {
      useUtils: () => ({
        dataPrivacy: {
          getSnapshot: {
            invalidate: async (input?: unknown) => void invalidated.project.push(input ?? "all"),
          },
          getOrganizationSnapshot: {
            invalidate: async (input?: unknown) =>
              void invalidated.organization.push(input ?? "all"),
          },
        },
      }),
      dataPrivacy: {
        getSnapshot: {
          useQuery: (input: unknown, options: { enabled: boolean }) => {
            if (options.enabled) projectRead.push(input);
            return { data: undefined, isLoading: options.enabled };
          },
        },
        getOrganizationSnapshot: {
          useQuery: (input: unknown, options: { enabled: boolean }) => {
            if (options.enabled) organizationRead.push(input);
            const failed = options.enabled && organizationReadState.error !== null;
            return {
              data: options.enabled && !failed ? snapshot : undefined,
              isLoading: false,
              error: failed ? organizationReadState.error : null,
              refetch: organizationReadState.refetch,
            };
          },
        },
        setForScope: { useMutation: mutation },
        removeForScope: { useMutation: mutation },
        setForOrganizationScope: {
          useMutation: () => ({ mutateAsync: setForOrganizationScope, isPending: false }),
        },
        removeForOrganizationScope: { useMutation: mutation },
        acceptPiiRedactionModel: { useMutation: mutation },
      },
    },
  };
});

/** A reader in organization org-1 with no team or project in scope. */
class OrganizationOnlyHost extends DataPrivacyHostApi {
  constructor(private query: Readonly<Record<string, string | undefined>> = {}) {
    super();
  }
  scope(): PrivacyHostScope {
    return { organizationId: "org-1", teamId: undefined, projectId: undefined };
  }
  route(): PrivacyRouteReading {
    return { params: {}, query: this.query };
  }
  setQuery(next: Readonly<Record<string, string | undefined>>): void {
    this.query = next;
  }
  succeeded(): void {}
  failed(): void {}
  licence(): PrivacyLicence {
    return "unknown";
  }
  mayManageLicence(): boolean {
    return false;
  }
  billingCurrency(): PrivacyBillingCurrencyReading {
    return "USD";
  }
  async refreshBillingCurrency(): Promise<void> {}
  navigate(): void {}
}

function renderScreen(host: DataPrivacyHostApi) {
  return renderWithDesignSystem(
    <DataPrivacyHostProvider value={host}>
      <DataPrivacyScreen />
    </DataPrivacyHostProvider>,
  );
}

describe("given the data privacy page with no project in scope", () => {
  beforeEach(() => {
    setForOrganizationScope.mockClear();
    projectRead.length = 0;
    organizationRead.length = 0;
    invalidated.project.length = 0;
    invalidated.organization.length = 0;
    organizationReadState.error = null;
    organizationReadState.refetch.mockClear();
  });

  /** @scenario "The settings page opened with no project in scope reads the organization settings" */
  it("reads the organization's settings and lists its rules", () => {
    renderScreen(new OrganizationOnlyHost());

    expect(organizationRead).toContainEqual({ organizationId: "org-1" });
    expect(projectRead).toEqual([]);
    expect(screen.getByRole("button", { name: "Actions for Acme privacy rule" })).toBeVisible();
  });

  /** @scenario "The settings page opened with no project in scope reads the organization settings" */
  it("saves a new rule at the organization through the organization-anchored write", async () => {
    const user = userEvent.setup();
    renderScreen(new OrganizationOnlyHost({ rule: "new" }));

    await user.click(await screen.findByLabelText("Input"));
    await user.click(await screen.findByRole("option", { name: /^Dropped/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(setForOrganizationScope).toHaveBeenCalledTimes(1));
    expect(setForOrganizationScope).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org-1",
        scope: { scopeType: "ORGANIZATION", scopeId: "org-1" },
        personalOnly: false,
      }),
    );
  });

  /** @scenario "An organization rule saved on the page marks every project's settings stale" */
  it("reads the organization settings and every cached project's settings again after a save", async () => {
    const user = userEvent.setup();
    renderScreen(new OrganizationOnlyHost({ rule: "new" }));

    await user.click(await screen.findByLabelText("Input"));
    await user.click(await screen.findByRole("option", { name: /^Dropped/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(invalidated.project).toEqual(["all"]));
    expect(invalidated.organization).toEqual(["all"]);
  });

  /** @scenario "A failed read of the organization settings offers Retry" */
  it("says the settings could not be loaded and reads them again on Retry", async () => {
    organizationReadState.error = new Error("network down");
    const user = userEvent.setup();
    renderScreen(new OrganizationOnlyHost());

    expect(screen.getByText("Couldn't load the privacy settings")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(organizationReadState.refetch).toHaveBeenCalledTimes(1);
  });
});
