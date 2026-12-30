/**
 * Data Privacy's answer to the port its screen declares: every method
 * projects a `@langwatch/browser-host` host service, so the module mounts it,
 * not the application. ARCHITECTURE.md §10.1.
 */

import {
  useUiDeployment,
  useUiHostServices,
  useUiScope,
  type UiFeedback,
  type UiNavigation,
  type UiRoute,
} from "@langwatch/browser-host/capabilities";
import { useUiFlags } from "@langwatch/browser-host/feature-flag";
import { creditsClient, currencyClient } from "@langwatch/enterprise-billing-client";
import {
  needsBilledCurrency,
  needsDetectedCurrency,
  usageCurrencyOf,
} from "@langwatch/enterprise-billing-contract";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import type { ReactNode } from "react";

import {
  DataPrivacyHostApi,
  DataPrivacyHostProvider,
  type PrivacyBillingCurrencyReading,
  type PrivacyFailureNotice,
  type PrivacyHostScope,
  type PrivacyLicence,
  type PrivacyRouteReading,
  type PrivacySuccessNotice,
} from "../model/data-privacy-host.ts";
import { mayReadSubscriptionPlan } from "../model/privacy-billing-currency.ts";
import { licenceOf, mayReadPlan } from "../model/privacy-licence.ts";
import {
  FAILED_CREDITS,
  NOT_SHOWN_CREDITS,
  type PrivacyStrictCredits,
  strictCreditsOf,
} from "../model/strict-credits.ts";
import { dataPrivacyApi } from "./data-privacy-api.ts";

class HostServiceDataPrivacyHost extends DataPrivacyHostApi {
  constructor(
    private readonly deps: {
      scope: PrivacyHostScope;
      route: UiRoute;
      navigation: UiNavigation;
      feedback: UiFeedback;
      strictCredits: PrivacyStrictCredits;
      readCreditsAgain: () => Promise<unknown>;
      licence: PrivacyLicence;
      mayManageLicence: boolean;
      billingCurrency: PrivacyBillingCurrencyReading;
      isOnFreePlan: boolean;
      readCurrencyAgain: () => Promise<unknown>;
    },
  ) {
    super();
  }

  scope(): PrivacyHostScope {
    return this.deps.scope;
  }

  route(): PrivacyRouteReading {
    const reading = this.deps.route.reading();
    return { params: reading.params, query: reading.query };
  }

  setQuery(
    next: Readonly<Record<string, string | undefined>>,
    options?: { replace?: boolean },
  ): void {
    this.deps.route.setQuery(next, options);
  }

  succeeded(notice: PrivacySuccessNotice): void {
    this.deps.feedback.succeeded(notice);
  }

  failed(failure: PrivacyFailureNotice): void {
    this.deps.feedback.failed(failure);
  }

  licence(): PrivacyLicence {
    return this.deps.licence;
  }

  mayManageLicence(): boolean {
    return this.deps.mayManageLicence;
  }

  billingCurrency(): PrivacyBillingCurrencyReading {
    return this.deps.billingCurrency;
  }

  async refreshBillingCurrency(): Promise<void> {
    await this.deps.readCurrencyAgain();
  }

  override isOnFreePlan(): boolean {
    return this.deps.isOnFreePlan;
  }

  navigate(to: string): void {
    this.deps.navigation.navigate(to);
  }

  override strictCredits(): PrivacyStrictCredits {
    return this.deps.strictCredits;
  }

  override async refreshStrictCredits(): Promise<void> {
    await this.deps.readCreditsAgain();
  }
}

/** A billed currency practically never changes, and each read may ask Stripe. */
const BILLED_CURRENCY_STALE_MS = 60 * 60 * 1000;

type CreditsReading = { strictCredits: PrivacyStrictCredits; readAgain: () => Promise<unknown> };

const NOT_READ: CreditsReading = { strictCredits: NOT_SHOWN_CREDITS, readAgain: async () => {} };

/** Who pays for Strict, from billing's client while it is shown; a failed read says so. */
function useStrictCredits({ organizationId }: { organizationId: string }): CreditsReading {
  const summary = creditsClient.credits.summary.useQuery({ organizationId }, { retry: false });
  const readAgain = () => summary.refetch();
  if (!summary.data) {
    return { strictCredits: summary.isError ? FAILED_CREDITS : NOT_SHOWN_CREDITS, readAgain };
  }
  const strictCredits = strictCreditsOf({
    available: summary.data.available,
    payer: summary.data.payer,
    balanceUsd: summary.data.balanceUsd,
    usageBilled: summary.data.planLabel === "pay_as_you_go",
  });
  return { strictCredits, readAgain };
}

/** The host with billing's answer on who pays for Strict, read only while credits show. */
function CreditsReadingMount({
  organizationId,
  children,
}: {
  organizationId: string;
  children?: ReactNode;
}) {
  const credits = useStrictCredits({ organizationId });
  return <PrivacyHostMount credits={credits}>{children}</PrivacyHostMount>;
}

/**
 * The mount the declaration names: one provider above the routed tree, so a
 * peer's screen reading this port finds it too. Default-exported because that
 * is what `mounts.load` resolves. Credits are read on Cloud with release_strict_credits on.
 */
export default function DataPrivacyHostMount({ children }: { children?: ReactNode }) {
  const { session } = useUiHostServices();
  const { isSaaS } = useUiDeployment();
  const { organizationId } = useUiScope().activeScope();
  const released = useUiFlags().flag(FrontendFlags.release_strict_credits) === true;
  const mayRead = mayReadSubscriptionPlan({
    isSaaS,
    organizationId: organizationId ?? void 0,
    canViewOrganization: session.hasPermission("organization:view"),
  });
  if (released && mayRead && organizationId) {
    return <CreditsReadingMount organizationId={organizationId}>{children}</CreditsReadingMount>;
  }
  return <PrivacyHostMount credits={NOT_READ}>{children}</PrivacyHostMount>;
}

function PrivacyHostMount({
  credits,
  children,
}: {
  credits: CreditsReading;
  children?: ReactNode;
}) {
  const { feedback, route, session, navigation } = useUiHostServices();
  const { isSaaS } = useUiDeployment();
  const uiScope = useUiScope();
  const { organizationId, projectId } = uiScope.activeScope();
  const teamId = uiScope.scopeHost()?.team()?.id;
  const planReader = {
    isSaaS,
    organizationId: organizationId ?? void 0,
    canViewOrganization: session.hasPermission("organization:view"),
  };
  // Self-hosted the plan is the licence the model comes with; on Cloud, the price's currency.
  const mayRead = mayReadPlan(planReader);
  const mayReadCurrency = mayReadSubscriptionPlan(planReader);
  const plan = dataPrivacyApi.plan.getActivePlan.useQuery(
    { organizationId: organizationId ?? "" },
    { enabled: mayRead || mayReadCurrency, retry: false },
  );
  const licence = licenceOf({ mayRead, plan });
  const asksBilled = needsBilledCurrency({ mayReadPlan: mayReadCurrency, plan });
  const billed = currencyClient.currency.billedCurrency.useQuery(
    { organizationId: organizationId ?? "" },
    { enabled: asksBilled, retry: false, staleTime: BILLED_CURRENCY_STALE_MS },
  );
  const reads = { mayReadPlan: mayReadCurrency, plan, billed };
  const asksDetected = isSaaS && !!organizationId && needsDetectedCurrency(reads);
  const detected = currencyClient.currency.detectCurrency.useQuery(
    {},
    { enabled: asksDetected, retry: false },
  );
  const billingCurrency = usageCurrencyOf({ ...reads, detected });
  const mayManageLicence = session.hasPermission("organization:manage");

  const host = new HostServiceDataPrivacyHost({
    scope: { organizationId: organizationId ?? void 0, teamId, projectId: projectId ?? void 0 },
    route,
    navigation,
    feedback,
    strictCredits: credits.strictCredits,
    readCreditsAgain: credits.readAgain,
    licence,
    mayManageLicence,
    billingCurrency,
    isOnFreePlan: isSaaS && !plan.isError && plan.data?.free === true,
    readCurrencyAgain: () =>
      Promise.all([
        plan.refetch(),
        ...(asksBilled ? [billed.refetch()] : []),
        ...(asksDetected ? [detected.refetch()] : []),
      ]),
  });
  return <DataPrivacyHostProvider value={host}>{children}</DataPrivacyHostProvider>;
}
