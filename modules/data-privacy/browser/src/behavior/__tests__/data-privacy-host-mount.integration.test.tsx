/**
 * The mount reads the plan's currency, and who pays for Strict off billing's credits summary.
 * Specs: modules/data-privacy/specs/pii-redaction-level-picker.feature and
 * modules/data-privacy/specs/strict-credits-screens.feature
 */
import {
  UiHostServicesContextProvider,
  UiScope,
  UiSession,
  type UiActiveScope,
  UiHostServiceProvider,
  type UiHostServices,
} from "@langwatch/browser-host/capabilities";
import { UiFlagsService } from "@langwatch/browser-host/feature-flag";
import type { UiSessionSnapshot } from "@langwatch/browser-host/session";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useDataPrivacyHost } from "../../model/data-privacy-host.ts";
import { api } from "../../ui/sections/__tests__/data-privacy-screen.pii-level.fixture.tsx";
import DataPrivacyHostMount from "../data-privacy-host-mount.tsx";

vi.mock("../data-privacy-api.ts", async () => {
  const { fakeDataPrivacyApi } =
    await import("../../ui/sections/__tests__/data-privacy-screen.pii-level.fixture.tsx");
  return { dataPrivacyApi: fakeDataPrivacyApi() };
});

const credits = vi.hoisted(() => ({ summary: vi.fn() }));
const billed = vi.hoisted(() => ({ currency: vi.fn(), detected: vi.fn() }));

vi.mock("@langwatch/enterprise-billing-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  creditsClient: { credits: { summary: { useQuery: credits.summary } } },
  currencyClient: {
    currency: {
      billedCurrency: { useQuery: billed.currency },
      detectCurrency: { useQuery: billed.detected },
    },
  },
}));

const noRefetch = async () => ({});

beforeEach(() => {
  billed.currency.mockReset();
  billed.currency.mockReturnValue({ isLoading: false, data: undefined, refetch: noRefetch });
  billed.detected.mockReset();
  billed.detected.mockReturnValue({
    isLoading: false,
    data: { currency: "USD", country: "US" },
    refetch: noRefetch,
  });
});

class TestScope extends UiScope {
  activeScope(): UiActiveScope {
    return { organizationId: "org-1", projectId: "proj-1" };
  }
}

class OrganizationViewer extends UiSession {
  constructor(private readonly canViewOrganization: boolean = true) {
    super();
  }

  currentUser() {
    return null;
  }

  hasPermission(permission: string): boolean {
    return permission !== "organization:view" || this.canViewOrganization;
  }

  isSettled(): boolean {
    return true;
  }

  override snapshot(): UiSessionSnapshot {
    return {
      session: { status: "anonymous", user: null },
      scope: { status: "ready", organization: { id: "org-1" }, team: undefined, project: void 0 },
      permissions: {
        status: "ready",
        isLoading: false,
        can: (permission: string) => this.hasPermission(permission),
        canInOrganization: (permission: string) => this.hasPermission(permission),
      },
    };
  }
}

function CurrencyReader() {
  const host = useDataPrivacyHost();
  return (
    <>
      <span data-testid="currency">{host.billingCurrency()}</span>
      <button type="button" onClick={() => void host.refreshBillingCurrency()}>
        Read the plan again
      </button>
    </>
  );
}

function FreePlanReader() {
  return <span data-testid="free-plan">{String(useDataPrivacyHost().isOnFreePlan())}</span>;
}

function CreditsReader() {
  const host = useDataPrivacyHost();
  return (
    <>
      <span data-testid="credits">{JSON.stringify(host.strictCredits())}</span>
      <button type="button" onClick={() => void host.refreshStrictCredits()}>
        Read the balance again
      </button>
    </>
  );
}

function renderOnCloud({
  strictCreditsReleased = false,
  reader = <CurrencyReader />,
  isSaaS = true,
  canViewOrganization = true,
}: {
  strictCreditsReleased?: boolean;
  reader?: ReactElement;
  isSaaS?: boolean;
  canViewOrganization?: boolean;
} = {}) {
  const services: UiHostServices = {
    ...createUiHostServicesFromHost(
      { route: () => ({ params: {}, query: {} }), navigate: () => void 0 },
      new OrganizationViewer(canViewOrganization),
    ),
    scope: new TestScope(),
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
  const flags = {
    flag: ({ name }: { name: string }) =>
      name === "release_strict_credits" ? strictCreditsReleased : false,
  };
  render(
    <UiHostServicesContextProvider value={services}>
      <UiHostServiceProvider value={new Map([[UiFlagsService.name, flags]])}>
        <DataPrivacyHostMount>{reader}</DataPrivacyHostMount>
      </UiHostServiceProvider>
    </UiHostServicesContextProvider>,
  );
}

const summaryOf = (answer: Record<string, unknown>) => ({
  available: true,
  balanceUsd: 0,
  runningLow: false,
  payer: "none",
  planLabel: "free",
  currency: "USD",
  spentFromCreditsThisMonthUsd: 0,
  expiringIn30DaysUsd: 0,
  purchases: [],
  ...answer,
});

describe("given the Data Privacy host mounted on LangWatch Cloud", () => {
  describe("when the organization's active plan is a euro Growth seat plan", () => {
    /** @scenario "Strict shows the euro price to an organization on a euro Growth subscription" */
    it("reads the subscription's currency as euros", () => {
      api.activePlan.mockReturnValue({
        isLoading: false,
        isError: false,
        data: { type: "GROWTH_SEAT_EUR_MONTHLY", free: false },
        refetch: noRefetch,
      });

      renderOnCloud();

      expect(screen.getByTestId("currency")).toHaveTextContent("EUR");
    });
  });

  describe("when no subscription names a currency", () => {
    /** @scenario "The price currency is the subscription's, else the one detected for the reader" */
    it.each(["EUR", "USD"] as const)("reads the detected %s", (currency) => {
      api.activePlan.mockReturnValue({
        isLoading: false,
        isError: false,
        data: { type: "FREE", free: false },
        refetch: noRefetch,
      });
      billed.detected.mockReturnValue({
        isLoading: false,
        data: { currency, country: "NL" },
        refetch: noRefetch,
      });

      renderOnCloud();

      expect(screen.getByTestId("currency")).toHaveTextContent(currency);
    });
  });

  describe("when the organization is billed in euros on a plan that names no currency", () => {
    /** @scenario "The price currency of a legacy or Enterprise plan is the one it is billed in" */
    it.each(["ACCELERATE", "ENTERPRISE"])("asks billing and reads euros on %s", (type) => {
      api.activePlan.mockReturnValue({
        isLoading: false,
        isError: false,
        data: { type, free: false },
        refetch: noRefetch,
      });
      billed.currency.mockReturnValue({ data: { currency: "EUR" }, refetch: noRefetch });

      renderOnCloud();

      expect(screen.getByTestId("currency")).toHaveTextContent("EUR");
      expect(billed.currency).toHaveBeenLastCalledWith(
        { organizationId: "org-1" },
        expect.objectContaining({ enabled: true }),
      );
    });
  });

  describe("when billing could not say what an Enterprise plan is billed in", () => {
    /** @scenario "The price currency of a legacy or Enterprise plan is the one it is billed in" */
    it("reads unknown, and asks billing again when the save tries again", async () => {
      api.activePlan.mockReturnValue({
        isLoading: false,
        isError: false,
        data: { type: "ENTERPRISE", free: false },
        refetch: noRefetch,
      });
      const refetch = vi.fn(async () => ({}));
      billed.currency.mockReturnValue({ isLoading: false, data: undefined, refetch });

      renderOnCloud();
      expect(screen.getByTestId("currency")).toHaveTextContent("unknown");
      await userEvent.setup().click(screen.getByRole("button", { name: "Read the plan again" }));

      await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    });
  });

  describe("when the plan read fails", () => {
    /** @scenario "A Strict rule save waits for the subscription's currency" */
    it("reads the currency as unknown, never dollars", () => {
      api.activePlan.mockReturnValue({ isLoading: false, isError: true, refetch: noRefetch });

      renderOnCloud();

      expect(screen.getByTestId("currency")).toHaveTextContent("unknown");
    });
  });

  describe("when a refresh fails after the plan answered in euros", () => {
    /** @scenario "A Strict rule save waits for the subscription's currency" */
    it("keeps reading euros", () => {
      api.activePlan.mockReturnValue({
        isLoading: false,
        isError: true,
        data: { type: "GROWTH_SEAT_EUR_MONTHLY", free: false },
        refetch: noRefetch,
      });

      renderOnCloud();

      expect(screen.getByTestId("currency")).toHaveTextContent("EUR");
    });
  });

  describe("when a waiting save asks for the plan again", () => {
    /** @scenario "A Strict rule save waits for the subscription's currency" */
    it("refetches the plan query", async () => {
      const refetch = vi.fn(async () => ({}));
      api.activePlan.mockReturnValue({ isLoading: false, isError: true, refetch });

      renderOnCloud();
      await userEvent.setup().click(screen.getByRole("button", { name: "Read the plan again" }));

      await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    });
  });
});

describe("given the Data Privacy host asked whether the organization is on a free plan", () => {
  /** @scenario "A free organization without the model is told the way back needs a paid plan" */
  it.each([
    { plan: "a free plan", isError: false, data: { type: "FREE", free: true }, answer: "true" },
    { plan: "a paid plan", isError: false, data: { type: "LAUNCH", free: false }, answer: "false" },
    { plan: "a plan that could not be read", isError: true, data: undefined, answer: "false" },
    {
      plan: "a free plan read before, and not now",
      isError: true,
      data: { type: "FREE", free: true },
      answer: "false",
    },
  ])("answers $answer for $plan, credits released or not", ({ isError, data, answer }) => {
    api.activePlan.mockReturnValue({ isLoading: false, isError, data, refetch: noRefetch });

    renderOnCloud({ reader: <FreePlanReader /> });

    expect(screen.getByTestId("free-plan")).toHaveTextContent(answer);
  });

  it("answers no for a self-hosted install", () => {
    api.activePlan.mockReturnValue({
      isLoading: false,
      isError: false,
      data: { type: "FREE", free: true },
      refetch: noRefetch,
    });

    renderOnCloud({ reader: <FreePlanReader />, isSaaS: false });

    expect(screen.getByTestId("free-plan")).toHaveTextContent("false");
  });
});

describe("given the Data Privacy host mounted on LangWatch Cloud with prepaid credits", () => {
  beforeEach(() => {
    credits.summary.mockReset();
    api.activePlan.mockReturnValue({ isLoading: false, isError: false, refetch: noRefetch });
  });

  /** @scenario "The host turns billing's answer into what the page says" */
  it.each([
    {
      answer: { payer: "credits", balanceUsd: 25, planLabel: "free" },
      kind: { kind: "credits", balanceUsd: 25, usageBilled: false },
    },
    {
      answer: { payer: "credits", balanceUsd: 25, planLabel: "pay_as_you_go" },
      kind: { kind: "credits", balanceUsd: 25, usageBilled: true },
    },
    {
      answer: { payer: "monthly_bill", planLabel: "pay_as_you_go" },
      kind: { kind: "monthly-bill" },
    },
    { answer: { payer: "none" }, kind: { kind: "empty" } },
    { answer: { payer: "unknown" }, kind: { kind: "not-shown" } },
    { answer: { payer: "none", available: false }, kind: { kind: "not-shown" } },
  ])("reads $kind.kind when billing answers $answer.payer", ({ answer, kind }) => {
    credits.summary.mockReturnValue({
      data: summaryOf(answer),
      isError: false,
      refetch: noRefetch,
    });

    renderOnCloud({ strictCreditsReleased: true, reader: <CreditsReader /> });

    expect(JSON.parse(screen.getByTestId("credits").textContent ?? "")).toEqual(kind);
    expect(credits.summary).toHaveBeenCalledWith({ organizationId: "org-1" }, expect.anything());
  });

  /** @scenario "The host turns billing's answer into what the page says" */
  it("reads failed when the summary read fails, and reads it again when asked", async () => {
    const refetch = vi.fn(async () => ({}));
    credits.summary.mockReturnValue({ data: undefined, isError: true, refetch });

    renderOnCloud({ strictCreditsReleased: true, reader: <CreditsReader /> });
    await userEvent.setup().click(screen.getByRole("button", { name: "Read the balance again" }));

    expect(JSON.parse(screen.getByTestId("credits").textContent ?? "")).toEqual({ kind: "failed" });
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
  });

  /** @scenario "With the release flag off, billing is not asked" */
  it("never reads the summary when release_strict_credits is off", () => {
    renderOnCloud({ strictCreditsReleased: false, reader: <CreditsReader /> });

    expect(credits.summary).not.toHaveBeenCalled();
    expect(JSON.parse(screen.getByTestId("credits").textContent ?? "")).toEqual({
      kind: "not-shown",
    });
  });

  /** @scenario "Off Cloud, or without organization:view, billing is not asked" */
  it.each([
    { where: "off Cloud", isSaaS: false, canViewOrganization: true },
    { where: "without organization:view", isSaaS: true, canViewOrganization: false },
  ])("never reads the summary $where", ({ isSaaS, canViewOrganization }) => {
    renderOnCloud({
      strictCreditsReleased: true,
      reader: <CreditsReader />,
      isSaaS,
      canViewOrganization,
    });

    expect(credits.summary).not.toHaveBeenCalled();
    expect(JSON.parse(screen.getByTestId("credits").textContent ?? "")).toEqual({
      kind: "not-shown",
    });
  });
});
