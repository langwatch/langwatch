/**
 * Shared doubles for the PII level suites: the api binding built with createApiFixture over one
 * mutable snapshot, a recording host, and the page rendered under Cloud or self-hosted flags.
 */

import {
  UiHostServiceProvider,
  UiHostServicesContextProvider,
  type UiHostServices,
} from "@langwatch/browser-host/capabilities";
import { UiFlagsService, type UiFlags } from "@langwatch/browser-host/feature-flag";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import {
  type DataPrivacyRule,
  type DataPrivacySnapshot,
  type PiiLevel,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ResolvedDataPrivacy,
  hidesNames,
} from "@langwatch/data-privacy-contract";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { expect, vi } from "vitest";

import type { dataPrivacyApi } from "../../../behavior/data-privacy-api.ts";
import {
  DataPrivacyHostApi,
  type PrivacyBillingCurrencyReading,
  DataPrivacyHostProvider,
  type PrivacyFailureNotice,
  type PrivacyHostScope,
  type PrivacyLicence,
  type PrivacyRouteReading,
  type PrivacySuccessNotice,
} from "../../../model/data-privacy-host.ts";
import { NOT_SHOWN_CREDITS, type PrivacyStrictCredits } from "../../../model/strict-credits.ts";

type Api = typeof dataPrivacyApi;
type Procedures = Api["dataPrivacy"];

/** What the organization's active plan read answers: loading, failed, or a plan type. */
export type ActivePlanReading = {
  isLoading: boolean;
  isError: boolean;
  data?: { type: string; free: boolean };
  refetch: () => Promise<unknown>;
};

export const api = {
  snapshot: undefined as DataPrivacySnapshot | undefined,
  invalidate: vi.fn(async () => undefined),
  setForScope: vi.fn(async (_input: unknown) => undefined),
  removeForScope: vi.fn(async (_input: unknown) => undefined),
  activePlan: vi.fn((): ActivePlanReading => ({
    isLoading: false,
    isError: false,
    data: { type: "FREE", free: true },
    refetch: async () => ({}),
  })),
  acceptPiiRedactionModel: vi.fn(async (_input: unknown) => undefined),
};

/** The binding the screen calls, answering only what the screen uses. */
export function fakeDataPrivacyApi(): Api {
  const procedures = createApiFixture<Procedures>(
    {
      getSnapshot: createApiFixture<Procedures["getSnapshot"]>({
        useQuery: (() => ({ data: api.snapshot, isLoading: false })) as never,
      }),
      setForScope: createApiFixture<Procedures["setForScope"]>({
        useMutation: (() => ({ mutateAsync: api.setForScope, isPending: false })) as never,
      }),
      removeForScope: createApiFixture<Procedures["removeForScope"]>({
        useMutation: (() => ({ mutateAsync: api.removeForScope, isPending: false })) as never,
      }),
      getOrganizationSnapshot: createApiFixture<Procedures["getOrganizationSnapshot"]>({
        useQuery: (() => ({ data: undefined, isLoading: false })) as never,
      }),
      setForOrganizationScope: createApiFixture<Procedures["setForOrganizationScope"]>({
        useMutation: (() => ({ mutateAsync: vi.fn(), isPending: false })) as never,
      }),
      removeForOrganizationScope: createApiFixture<Procedures["removeForOrganizationScope"]>({
        useMutation: (() => ({ mutateAsync: vi.fn(), isPending: false })) as never,
      }),
      acceptPiiRedactionModel: createApiFixture<Procedures["acceptPiiRedactionModel"]>({
        useMutation: (() => ({
          mutateAsync: api.acceptPiiRedactionModel,
          isPending: false,
        })) as never,
      }),
    },
    "dataPrivacyApi.dataPrivacy",
  );
  return createApiFixture<Api>(
    {
      useUtils: (() => ({
        dataPrivacy: {
          getSnapshot: { invalidate: api.invalidate },
          getOrganizationSnapshot: { invalidate: api.invalidate },
        },
      })) as never,
      dataPrivacy: procedures,
      plan: createApiFixture<Api["plan"]>(
        {
          getActivePlan: createApiFixture<Api["plan"]["getActivePlan"]>({
            useQuery: (() => api.activePlan()) as never,
          }),
        },
        "dataPrivacyApi.plan",
      ),
    },
    "dataPrivacyApi",
  );
}

function resolved(level: PiiLevel, entities: string[]): ResolvedDataPrivacy {
  return { ...PLATFORM_DEFAULT_DATA_PRIVACY, pii: { level, entities, exceptPatterns: [] } };
}

export function snapshotWith({
  level = "essential",
  entities = [],
  rules = [],
  canWriteOrganization = true,
  accepted = true,
  organizationId = "org-1",
  financing,
  rulesHidingNames = rules.filter(({ config }) => hidesNames(config.pii)).length,
}: {
  level?: PiiLevel;
  entities?: string[];
  rules?: DataPrivacyRule[];
  canWriteOrganization?: boolean;
  /** An organization admin accepted the PII redaction model's price. */
  accepted?: boolean;
  /** The organization the shown project belongs to. */
  organizationId?: string;
  /** Whether LangWatch pays the model for the organization, and what it would pay. */
  financing?: DataPrivacySnapshot["piiModelFinancing"];
  /** More than `rules` holds when the reader may not see the others. */
  rulesHidingNames?: number;
} = {}): DataPrivacySnapshot {
  return {
    projectId: "proj-1",
    available: {
      organization: canWriteOrganization ? { id: organizationId, name: "Acme" } : null,
      departments: [],
      teams: [{ id: "team-1", name: "Platform" }],
      projects: [{ id: "proj-1", name: "Web App", teamId: "team-1" }],
    },
    audienceOptions: { groups: [], apiKeys: [], canAddApiKeys: false },
    effective: resolved(level, entities),
    effectiveTeam: resolved(level, entities),
    effectiveTeams: {},
    effectiveProjects: {},
    effectiveOrganization: resolved(level, entities),
    rules,
    piiRedactionModelAccepted: accepted,
    piiModelFinancing: financing,
    rulesHidingNames,
  };
}

export const organizationRuleWith = (config: DataPrivacyRule["config"]): DataPrivacyRule => ({
  scopeType: "ORGANIZATION",
  scopeId: "org-1",
  name: "Acme",
  personalOnly: false,
  config,
});

export const projectRuleWith = (config: DataPrivacyRule["config"]): DataPrivacyRule => ({
  scopeType: "PROJECT",
  scopeId: "proj-1",
  name: "Web App",
  personalOnly: false,
  config,
});

export class TestPrivacyHost extends DataPrivacyHostApi {
  readonly successes: PrivacySuccessNotice[] = [];
  readonly failures: PrivacyFailureNotice[] = [];

  constructor(
    private query: Readonly<Record<string, string | undefined>> = {},
    private readonly plan: {
      licence: PrivacyLicence;
      mayManageLicence: boolean;
      billingCurrency?: PrivacyBillingCurrencyReading;
      strictCredits?: PrivacyStrictCredits;
      isOnFreePlan?: boolean;
    } = {
      licence: "enterprise",
      mayManageLicence: true,
    },
  ) {
    super();
  }

  /** Where the page sent the reader, in order. */
  readonly navigations: string[] = [];

  navigate(to: string): void {
    this.navigations.push(to);
  }

  override strictCredits(): PrivacyStrictCredits {
    return this.plan.strictCredits ?? NOT_SHOWN_CREDITS;
  }

  override isOnFreePlan(): boolean {
    return this.plan.isOnFreePlan ?? false;
  }

  billingCurrency(): PrivacyBillingCurrencyReading {
    return this.plan.billingCurrency ?? "USD";
  }

  /** How many times the page asked for the plan again. */
  refreshes = 0;

  async refreshBillingCurrency(): Promise<void> {
    this.refreshes += 1;
  }

  /** How many times the page asked billing for the balance again. */
  creditRefreshes = 0;

  override async refreshStrictCredits(): Promise<void> {
    this.creditRefreshes += 1;
  }

  licence(): PrivacyLicence {
    return this.plan.licence;
  }

  mayManageLicence(): boolean {
    return this.plan.mayManageLicence;
  }

  scope(): PrivacyHostScope {
    return { organizationId: "org-1", teamId: "team-1", projectId: "proj-1" };
  }

  route(): PrivacyRouteReading {
    return { params: {}, query: this.query };
  }

  setQuery(next: Readonly<Record<string, string | undefined>>): void {
    this.query = next;
  }

  succeeded(notice: PrivacySuccessNotice): void {
    this.successes.push(notice);
  }

  failed(failure: PrivacyFailureNotice): void {
    this.failures.push(failure);
  }
}

/**
 * Renders the page; `rerender` renders it again over the current snapshot. `answerPlan` mounts a
 * new host as the plan answering does, `mounted` reads it, `setFlag` changes a flag live
 * and `navigate` changes the address.
 */
export function renderScreen({
  screenElement,
  flagOn,
  free = false,
  splitFlag = false,
  isSaaS = true,
  licence = "enterprise",
  mayManageLicence = true,
  billingCurrency = "USD",
  strictCredits = NOT_SHOWN_CREDITS,
  isOnFreePlan = false,
  query = {},
}: {
  screenElement: ReactElement;
  flagOn: boolean;
  free?: boolean;
  /** The organization's release_pii_redaction_model_split_enabled flag (ADR-207). */
  splitFlag?: boolean;
  isSaaS?: boolean;
  licence?: PrivacyLicence;
  mayManageLicence?: boolean;
  billingCurrency?: PrivacyBillingCurrencyReading;
  /** Who pays for Strict, as billing answers it while prepaid credits are released. */
  strictCredits?: PrivacyStrictCredits;
  isOnFreePlan?: boolean;
  query?: Record<string, string>;
}) {
  const host = new TestPrivacyHost(query, {
    licence,
    mayManageLicence,
    billingCurrency,
    strictCredits,
    isOnFreePlan,
  });
  let mounted = host;
  const flagsAnswering = (answers: Readonly<Record<string, boolean>>): UiFlags => ({
    flag: ({ name }) => answers[name] ?? false,
  });
  let answers: Record<string, boolean> = {
    release_pii_redaction_model_enabled: flagOn,
    release_pii_redaction_model_free: free,
    release_pii_redaction_model_split_enabled: splitFlag,
  };
  let flags = flagsAnswering(answers);
  const services: UiHostServices = {
    ...createUiHostServicesFromHost({ route: () => ({ params: {}, query }), navigate: () => {} }),
    deployment: {
      isDevelopment: false,
      isSaaS,
      appBaseUrl: "http://localhost",
      hasNlpService: true,
      hasLangevals: true,
      hasEmailProvider: false,
      hasCloudOps: false,
    },
  };
  const tree = () => (
    <UiHostServicesContextProvider value={services}>
      <UiHostServiceProvider value={new Map([[UiFlagsService.name, flags]])}>
        <DataPrivacyHostProvider value={mounted}>{screenElement}</DataPrivacyHostProvider>
      </UiHostServiceProvider>
    </UiHostServicesContextProvider>
  );
  const result = renderWithDesignSystem(tree());
  const answerPlan = (answered: PrivacyBillingCurrencyReading) => {
    mounted = new TestPrivacyHost(query, {
      licence,
      mayManageLicence,
      billingCurrency: answered,
      strictCredits,
      isOnFreePlan,
    });
    result.rerender(tree());
  };
  // A new flags object, as the flags service hands out when an answer changes.
  const setFlag = ({ name, on }: { name: string; on: boolean }) => {
    answers = { ...answers, [name]: on };
    flags = flagsAnswering(answers);
    result.rerender(tree());
  };
  // A route change the page did not make, as browser Back is: the new address, rendered again.
  const navigate = (next: Record<string, string>) => {
    mounted.setQuery(next);
    result.rerender(tree());
  };
  return {
    host,
    rerender: () => result.rerender(tree()),
    answerPlan,
    setFlag,
    navigate,
    mounted: () => mounted,
  };
}

export const confirmStrict = async () =>
  userEvent.setup().click(await screen.findByRole("button", { name: "Turn on Strict" }));

export const noPickerOrPrice = () => {
  expect(
    screen.queryByRole("radiogroup", { name: "PII redaction level for this organization" }),
  ).toBeNull();
  expect(screen.queryByText(/\$0\.50/)).toBeNull();
};

export const picker = () =>
  screen.getByRole("radiogroup", { name: "PII redaction level for this organization" });

export const levelRadio = (name: "Essential" | "Strict") =>
  within(picker()).getByRole("radio", { name: new RegExp(`^${name}`) });

/** Ark marks the picked card itself; the hidden native input keeps the last click. */
export const pickedLevel = () =>
  within(picker())
    .getAllByText(/^(Essential|Strict)$/)
    .find((label) => label.getAttribute("data-state") === "checked")?.textContent;

export const effectivePii = () =>
  within(screen.getByRole("table", { name: "Effective privacy settings" }))
    .getByText("PII redaction")
    .closest("tr")?.textContent ?? "";
